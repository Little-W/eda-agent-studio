import { afterEach, expect, it, vi } from "vitest";
import { RoutingWorkers } from "./routing-worker.js";

class TestWorker extends EventTarget {
  static current: TestWorker;
  static started = 0;
  constructor() {
    super();
    TestWorker.current = this;
    TestWorker.started++;
  }

  postMessage = vi.fn();
  terminate = vi.fn();
}

afterEach(() => vi.unstubAllGlobals());

it("uses completed routes across canvases only for the same routing geometry", () => {
  vi.stubGlobal("Worker", TestWorker);
  const first = new RoutingWorkers(vi.fn());
  const nextPost = vi.fn();
  const next = new RoutingWorkers(nextPost);
  const inputs = [
    { id: "one", start: { x: 10, y: 20 }, end: { x: 50, y: 20 }, startAxis: 0, endAxis: 0 },
  ] as const;
  const payload = {
    documentKey: "cache across canvases",
    revision: 11,
    routingRevision: 0,
    inputs: [...inputs],
    boxes: [{ id: "block", x: 30, y: 40, w: 30, h: 30 }],
  };
  const routes = [["one", { points: [inputs[0].start, inputs[0].end] }]];

  try {
    first.prime();
    first.route({ type: "route", workerId: 1, payload });
    expect(TestWorker.started).toBe(1);
    TestWorker.current.dispatchEvent(
      new MessageEvent("message", {
        data: { documentKey: payload.documentKey, revision: payload.revision, routes },
      }),
    );
    first.close();

    next.route({ type: "route", workerId: 2, payload: { ...payload, revision: 21 } });
    expect(TestWorker.started).toBe(1);
    expect(nextPost).toHaveBeenCalledWith("routeResult", {
      workerId: 2,
      result: { documentKey: payload.documentKey, revision: 21, routes },
    });

    next.route({
      type: "route",
      workerId: 2,
      payload: { ...payload, revision: 22, boxes: [{ ...payload.boxes[0]!, x: 47 }] },
    });
    expect(TestWorker.started).toBe(2);
  } finally {
    first.close();
    next.close();
  }
});
