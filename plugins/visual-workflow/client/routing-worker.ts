import type { z } from "zod";
import type { frameMessage } from "../shared/dsh-workbench.js";
import { routingWorkerScript } from "./generated/routing-worker.gen.js";

type RoutingRequest = Extract<z.output<typeof frameMessage>, { type: "route" }>;

export class RoutingWorkers {
  private readonly workers = new Map<number, Worker>();
  private url?: string;

  constructor(private readonly post: (type: string, data: object) => void) {}

  route({ workerId, payload }: RoutingRequest) {
    try {
      let worker = this.workers.get(workerId);
      if (!worker) {
        if (this.workers.size >= 4) throw new Error("Too many active canvases");
        this.url ??= URL.createObjectURL(
          new Blob([routingWorkerScript], { type: "text/javascript" }),
        );
        worker = new Worker(this.url, { type: "module" });
        worker.addEventListener("message", ({ data }) =>
          this.post("routeResult", { workerId, result: data }),
        );
        worker.addEventListener("error", () => {
          this.stop(workerId);
          this.post("routeError", { workerId });
        });
        this.workers.set(workerId, worker);
      }
      worker.postMessage(payload, []);
    } catch {
      this.stop(workerId);
      this.post("routeError", { workerId });
    }
  }

  stop(id: number) {
    this.workers.get(id)?.terminate();
    this.workers.delete(id);
  }

  close() {
    for (const id of this.workers.keys()) this.stop(id);
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }
}
