import type { z } from "zod";
import type { frameMessage } from "../shared/dsh-workbench.js";
import { RoutingCache, routingSceneKey } from "../shared/routing-cache.js";
import { routingWorkerScript } from "./generated/routing-worker.gen.js";

type RoutingRequest = Extract<z.output<typeof frameMessage>, { type: "route" }>;
const savedRoutes = new RoutingCache<unknown[]>();

interface ActiveWorker {
  worker: Worker;
  receive: (event: MessageEvent) => void;
  fail: () => void;
}

export class RoutingWorkers {
  private readonly workers = new Map<number, ActiveWorker>();
  private readonly pending = new Map<
    number,
    { documentKey: string; key: string; revision: number }
  >();
  private url?: string;
  private spare?: Worker;

  constructor(private readonly post: (type: string, data: object) => void) {}

  private createWorker() {
    this.url ??= URL.createObjectURL(new Blob([routingWorkerScript], { type: "text/javascript" }));
    return new Worker(this.url, { type: "module" });
  }

  prime() {
    if (this.spare || this.workers.size) return;
    try {
      const worker = this.createWorker();
      this.spare = worker;
      worker.addEventListener(
        "error",
        () => {
          if (this.spare !== worker) return;
          this.spare = undefined;
          worker.terminate();
        },
        { once: true },
      );
    } catch {
      // If initialization fails, the first request reports the routing error.
    }
  }

  private takeWorker(workerId: number) {
    if (this.workers.size >= 4) throw new Error("Too many active canvases");
    const worker = this.spare ?? this.createWorker();
    this.spare = undefined;
    const receive = ({ data }: MessageEvent) => {
      const request = this.pending.get(workerId);
      if (
        !request ||
        request.revision !== data?.revision ||
        request.documentKey !== data.documentKey
      )
        return;
      this.pending.delete(workerId);
      if (Array.isArray(data.routes)) savedRoutes.set(request.key, data.routes);
      this.post("routeResult", { workerId, result: data });
    };
    const fail = () => {
      this.stop(workerId, false);
      this.post("routeError", { workerId });
    };
    const active = { worker, receive, fail };
    worker.addEventListener("message", receive);
    worker.addEventListener("error", fail);
    this.workers.set(workerId, active);
    return active;
  }

  route({ workerId, payload }: RoutingRequest) {
    try {
      const { documentKey, revision, routingRevision, inputs, boxes } = payload;
      const key = routingSceneKey(documentKey, routingRevision, inputs, boxes);
      const cached = savedRoutes.get(key);
      if (cached) {
        this.post("routeResult", { workerId, result: { documentKey, revision, routes: cached } });
        return;
      }
      const active = this.workers.get(workerId) ?? this.takeWorker(workerId);
      this.pending.set(workerId, { documentKey, key, revision });
      active.worker.postMessage(payload, []);
    } catch {
      this.stop(workerId, false);
      this.post("routeError", { workerId });
    }
  }

  stop(id: number, retain = true) {
    const active = this.workers.get(id);
    if (active) {
      const { worker, receive, fail } = active;
      worker.removeEventListener("message", receive);
      worker.removeEventListener("error", fail);
      if (retain && !this.spare && !this.pending.has(id)) this.spare = worker;
      else worker.terminate();
    }
    this.workers.delete(id);
    this.pending.delete(id);
  }

  close() {
    for (const id of this.workers.keys()) this.stop(id, false);
    this.spare?.terminate();
    this.spare = undefined;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }
}
