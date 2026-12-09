import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { setTimeout } from "node:timers/promises";
import { z } from "zod";
import { afterSettled } from "./records.js";
import type { FlowDocument } from "./workbench-domain.gen.js";

const maxRequestBytes = 256_000;
const maxConcurrent = 4;
const requestTimeout = 120_000;
const messageContent = z.union([
  z.string().max(32768),
  z
    .array(z.object({ type: z.literal("text"), text: z.string().max(32768) }))
    .max(80)
    .transform((blocks) => blocks.map(({ text }) => text).join("")),
]);
const userIdentifier = z.string().trim().min(1).max(200);
const completionInput = z.object({
  user_id: userIdentifier.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(["system", "developer", "user", "assistant"]),
        content: messageContent,
      }),
    )
    .min(1)
    .max(80)
    .refine((messages) => messages.some((row) => row.role === "user" && row.content.trim()), {
      message: "Supply at least one non-empty user message.",
    }),
  stream: z.boolean().default(false),
});

export type Completion = Omit<z.output<typeof completionInput>, "user_id"> & { userKey: string };
export type Execute = (input: Completion, signal: AbortSignal) => Promise<string>;

class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function requestError(error: unknown, timedOut: boolean) {
  if (timedOut) return new RequestError(504, "workflow_timeout", "The workflow request timed out.");
  if (error instanceof RequestError) return error;
  return new RequestError(
    500,
    "workflow_failed",
    error instanceof Error ? error.message : String(error),
  );
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(value));
}

function hash(value: string) {
  return createHash("sha256").update(value).digest();
}

function keyMatches(header: unknown, token: string) {
  return typeof header === "string" && timingSafeEqual(hash(header), hash(`Bearer ${token}`));
}

function chunk(
  id: string,
  model: string,
  delta: { role?: "assistant"; content?: string },
  finishReason: "stop" | null = null,
) {
  return `data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    model,
    created: Math.floor(Date.now() / 1000),
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`;
}

function* chunks(id: string, model: string, output: string) {
  const characters = [...output];
  for (let offset = 0; offset < characters.length; offset += 512) {
    yield chunk(id, model, { content: characters.slice(offset, offset + 512).join("") });
  }
  yield chunk(id, model, {}, "stop");
  yield "data: [DONE]\n\n";
}

async function readCompletion(request: IncomingMessage, signal: AbortSignal): Promise<Completion> {
  const declared = Number(request.headers["content-length"]);
  if (declared > maxRequestBytes)
    throw new RequestError(413, "body_too_large", "Request is too large.");
  let size = 0;
  const parts: Buffer[] = [];
  for await (const part of request.iterator({ destroyOnReturn: false })) {
    signal.throwIfAborted();
    const buffer = Buffer.isBuffer(part) ? part : Buffer.from(part);
    size += buffer.length;
    if (size > maxRequestBytes) {
      request.resume();
      throw new RequestError(413, "body_too_large", "Request is too large.");
    }
    parts.push(buffer);
  }
  let parsed: z.output<typeof completionInput>;
  try {
    parsed = completionInput.parse(JSON.parse(Buffer.concat(parts).toString()));
  } catch {
    throw new RequestError(
      400,
      "invalid_messages",
      "Supply a messages array that includes non-empty user text.",
    );
  }
  const { user_id: bodyUserId, ...input } = parsed;
  const headerUserId = userIdentifier.safeParse(request.headers["x-user-id"]);
  const userId = bodyUserId ?? (headerUserId.success ? headerUserId.data : undefined);
  if (!userId)
    throw new RequestError(400, "missing_user_id", "Supply user_id or the X-User-Id header.");
  if (bodyUserId && headerUserId.success && bodyUserId !== headerUserId.data) {
    throw new RequestError(
      400,
      "conflicting_user_id",
      "The request body and X-User-Id header specify different users.",
    );
  }
  return { ...input, userKey: hash(`api:${userId}`).toString("hex") };
}

interface ActiveService {
  server: Server;
  lifecycle: AbortController;
  port: number;
  token: string;
  model: string;
  execute: Execute;
  inFlight: number;
  operations: Set<Promise<unknown>>;
  users: Map<string, Promise<string>>;
}

export class WorkflowServices {
  private readonly running = new Map<string, ActiveService>();
  private readonly transitions = new Map<string, Promise<unknown>>();
  private closed = false;

  view(document: FlowDocument) {
    const active = this.running.get(document.id);
    return {
      ...document,
      status: active ? "running" : "stopped",
      port: active?.port ?? null,
      endpoint: active ? `http://127.0.0.1:${active.port}/v1` : null,
      apiKey: active?.token,
      model: active?.model,
    };
  }

  private async transition<T>(id: string, action: () => Promise<T>) {
    const next = afterSettled(this.transitions.get(id) ?? Promise.resolve(), action);
    this.transitions.set(id, next);
    try {
      return await next;
    } finally {
      if (this.transitions.get(id) === next) this.transitions.delete(id);
    }
  }

  async stop(id: string) {
    await this.transition(id, async () => {
      const active = this.running.get(id);
      if (!active) return;
      this.running.delete(id);
      active.lifecycle.abort();
      await new Promise<void>((done) => {
        active.server.close(() => done());
        active.server.closeAllConnections();
      });
      await Promise.allSettled(active.operations);
    });
  }

  async close() {
    this.closed = true;
    await Promise.all(
      [...new Set([...this.running.keys(), ...this.transitions.keys()])].map((id) => this.stop(id)),
    );
  }

  start(document: FlowDocument, model: string, execute: Execute) {
    return this.transition(document.id, async () => {
      if (this.closed) throw new Error("The workflow service host is closed.");
      if (this.running.has(document.id)) return this.view(document);
      const token = randomBytes(24).toString("base64url");
      const lifecycle = new AbortController();
      const server = createServer(
        { requestTimeout, headersTimeout: 30_000 },
        (request, response) => {
          const operation = this.serve(active, request, response);
          active.operations.add(operation);
          void operation
            .finally(() => active.operations.delete(operation))
            .catch(() => response.destroy());
        },
      );
      const active: ActiveService = {
        server,
        lifecycle,
        token,
        model,
        execute,
        port: 0,
        inFlight: 0,
        operations: new Set(),
        users: new Map(),
      };
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          server.off("error", reject);
          resolve();
        });
      });
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        throw new Error("No local service port.");
      }
      active.port = address.port;
      this.running.set(document.id, active);
      return this.view(document);
    });
  }

  private complete(active: ActiveService, input: Completion, signal: AbortSignal) {
    signal.throwIfAborted();
    if (input.model && input.model !== active.model) {
      throw new RequestError(
        400,
        "unsupported_model",
        "Choose the model advertised by this workflow service.",
      );
    }
    if (active.inFlight >= maxConcurrent)
      throw new RequestError(429, "service_busy", "The workflow service is busy.");
    active.inFlight++;
    const next = afterSettled(active.users.get(input.userKey) ?? Promise.resolve(), async () => {
      signal.throwIfAborted();
      return active.execute(input, signal);
    });
    active.users.set(input.userKey, next);
    return next.finally(() => {
      active.inFlight--;
      if (active.users.get(input.userKey) === next) active.users.delete(input.userKey);
    });
  }

  private async serve(active: ActiveService, request: IncomingMessage, response: ServerResponse) {
    const cancelled = new AbortController();
    const onClose = () => cancelled.abort();
    response.once("close", onClose);
    const timeout = AbortSignal.timeout(requestTimeout);
    const signal = AbortSignal.any([active.lifecycle.signal, cancelled.signal, timeout]);
    try {
      if (!keyMatches(request.headers.authorization, active.token)) {
        throw new RequestError(
          401,
          "invalid_api_key",
          "The workflow service requires its API key.",
        );
      }
      if (request.url === "/v1/models" && request.method === "GET") {
        json(response, 200, {
          object: "list",
          data: [{ id: active.model, object: "model", created: 0, owned_by: "paseo" }],
        });
        return;
      }
      if (request.url !== "/v1/chat/completions" || request.method !== "POST") {
        throw new RequestError(404, "not_found", "Endpoint not found.");
      }
      const input = await readCompletion(request, signal);
      const id = `chatcmpl-${randomUUID()}`;
      const result = this.complete(active, input, signal);
      if (input.stream) {
        response.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
        });
        response.write(chunk(id, active.model, { role: "assistant" }));
      }
      const output = await result;
      signal.throwIfAborted();
      if (input.stream) {
        for (const line of chunks(id, active.model, output)) response.write(line);
        response.end();
      } else
        json(response, 200, {
          id,
          object: "chat.completion",
          model: active.model,
          created: Math.floor(Date.now() / 1000),
          choices: [
            { index: 0, message: { role: "assistant", content: output }, finish_reason: "stop" },
          ],
        });
    } catch (error) {
      if (cancelled.signal.aborted || active.lifecycle.signal.aborted) return;
      const problem = requestError(error, timeout.aborted);
      const body = { error: { message: problem.message, code: problem.code } };
      if (response.headersSent) response.end(`data: ${JSON.stringify(body)}\n\ndata: [DONE]\n\n`);
      else json(response, problem.status, body);
    } finally {
      response.off("close", onClose);
    }
  }

  async debug(
    id: string,
    prompt: string,
    signal: AbortSignal,
    emit: (line: string) => Promise<void>,
  ) {
    const active = this.running.get(id);
    if (!active) throw new Error("Start the service before opening its debug console.");
    const combined = AbortSignal.any([
      active.lifecycle.signal,
      signal,
      AbortSignal.timeout(requestTimeout),
    ]);
    const operation = (async () => {
      const completionId = `chatcmpl-${randomUUID()}`;
      const output = await this.complete(
        active,
        {
          messages: [{ role: "user", content: prompt }],
          stream: true,
          userKey: hash("workbench-debug").toString("hex"),
        },
        combined,
      );
      combined.throwIfAborted();
      for (const line of chunks(completionId, active.model, output)) await emit(line.trimEnd());
    })();
    active.operations.add(operation);
    try {
      await operation;
    } finally {
      active.operations.delete(operation);
    }
  }
}

export async function untilRunEnds<T extends { status: string }>(
  read: () => Promise<T>,
  signal: AbortSignal,
) {
  for (;;) {
    signal.throwIfAborted();
    const run = await read();
    if (run.status !== "running") return run;
    await setTimeout(400, undefined, { signal });
  }
}
