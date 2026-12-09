import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { draft } from "./graphs.js";
import { WorkflowServices } from "./workbench-service.js";

const services = new WorkflowServices();
const model = "codex/test-model";
const document = () => ({ ...draft("Service"), mode: "mode2" as const, sessionId: randomUUID() });
const modelHeaders = (key: string) => ({
  Authorization: `Bearer ${key}`,
  "Content-Type": "application/json",
});
const completionBody = (content: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ messages: [{ role: "user", content }], ...extra });

const startedIds = new Set<string>();
afterEach(async () => {
  await Promise.all([...startedIds].map((id) => services.stop(id)));
  startedIds.clear();
});

async function start(execute: Parameters<typeof services.start>[2]) {
  const doc = document();
  startedIds.add(doc.id);
  const view = await services.start(doc, model, execute);
  if (!view.endpoint || !view.apiKey) throw new Error("Service did not start.");
  const headers = modelHeaders(view.apiKey);
  return {
    doc,
    view,
    headers,
    call: (
      user: string,
      prompt: string,
      extra: Record<string, unknown> = {},
      signal?: AbortSignal,
    ) =>
      fetch(`${view.endpoint}/chat/completions`, {
        method: "POST",
        signal,
        headers: { ...headers, "X-User-Id": user },
        body: completionBody(prompt, extra),
      }),
  };
}

test("serves authenticated model discovery and sends the same output through JSON, SSE and debug", async () => {
  const execute = vi.fn(async () => "workflow output ✅");
  const { doc, view, headers, call } = await start(execute);
  expect(view.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
  expect((await fetch(`${view.endpoint}/models`)).status).toBe(401);
  const modelList = await fetch(`${view.endpoint}/models`, { headers });
  expect(await modelList.json()).toMatchObject({ data: [{ id: model }] });
  const missing = await fetch(`${view.endpoint}/chat/completions`, {
    method: "POST",
    headers,
    body: completionBody("test"),
  });
  expect(missing.status).toBe(400);
  expect(await missing.json()).toMatchObject({ error: { code: "missing_user_id" } });
  const unknown = await call("user-a", "test", { model: "not-model", stream: true });
  expect(unknown.status).toBe(400);
  const response = await call("user-a", "test", { model });
  expect(await response.json()).toMatchObject({
    choices: [{ message: { content: "workflow output ✅" } }],
  });
  const stream = await call("user-a", "test", { stream: true });
  expect(stream.headers.get("content-type")).toContain("text/event-stream");
  expect(await stream.text()).toContain("data: [DONE]");
  const emit = vi.fn(async () => {});
  await services.debug(doc.id, "test", new AbortController().signal, emit);
  expect(emit.mock.calls.flat().join("\n")).toContain("workflow output ✅");
  expect(execute.mock.calls).toHaveLength(3);
});

test("serializes requests from the same user without sharing identity with another user", async () => {
  const began: { prompt: string; key: string }[] = [];
  let release!: () => void;
  const blocking = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { call } = await start(async (input) => {
    const prompt = input.messages[0]!.content;
    began.push({ prompt, key: input.userKey });
    if (prompt === "first") await blocking;
    return prompt;
  });
  const first = call("user-a", "first");
  const results = [first];
  try {
    await expect.poll(() => began.map(({ prompt }) => prompt)).toEqual(["first"]);
    results.push(call("user-a", "second"), call("user-b", "other"));
    await expect.poll(() => began.map(({ prompt }) => prompt)).toEqual(["first", "other"]);
  } finally {
    release();
    await Promise.all(results);
  }
  expect(began.map(({ prompt }) => prompt)).toEqual(["first", "other", "second"]);
  expect(began[0]!.key).toBe(began[2]!.key);
  expect(began[0]!.key).not.toBe(began[1]!.key);
  expect(began[0]!.key).not.toContain("user-a");
});

test("cancels an active request when the service stops", async () => {
  const started = vi.fn();
  const cancelled = vi.fn();
  const { doc, call } = await start(async (_input, signal) => {
    started();
    return new Promise<string>((_, reject) =>
      signal.addEventListener(
        "abort",
        () => {
          cancelled();
          reject(signal.reason);
        },
        { once: true },
      ),
    );
  });
  const result = call("user-a", "cancel me").catch(() => null);
  await expect.poll(() => started.mock.calls.length).toBe(1);
  await services.stop(doc.id);
  expect(cancelled).toHaveBeenCalledOnce();
  expect(await result).toBeNull();
});
