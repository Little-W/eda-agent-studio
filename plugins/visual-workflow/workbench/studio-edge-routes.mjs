import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RoutingCache, routingSceneKey } from "../shared/routing-cache.ts";
import { createRoutingWorker } from "./frame.mjs";

const cache = new RoutingCache();
const noRoutes = new Map();
export const noVisibleEdges = [];
const routeTimeout = 20_000;

function routingEdgesForDrag(edges, scene) {
  if (!scene) return edges;
  const inputs = new Map(scene.inputs.map((input) => [input.id, input]));
  return edges.map((edge) => {
    const input = inputs.get(edge.id);
    if (!input) return edge;
    return {
      ...edge,
      appearance: {
        ...edge.appearance,
        sourceSide: input.startAxis === 1 ? "bottom" : "right",
        targetSide: input.endAxis === 1 ? "top" : "left",
      },
    };
  });
}

function provisionalRoute(input) {
  const step = (point, axis, delta) => ({
    x: point.x + (axis === 1 ? 0 : delta),
    y: point.y + (axis === 1 ? delta : 0),
  });
  const a = step(input.start, input.startAxis, 32);
  const b = step(input.end, input.endAxis, -32);
  const x = (a.x + b.x) / 2;
  const y = (a.y + b.y) / 2;
  let bends;
  if (input.waypoints?.length) bends = input.waypoints;
  else if (input.startAxis !== input.endAxis)
    bends = [input.startAxis === 1 ? { x: a.x, y: b.y } : { x: b.x, y: a.y }];
  else if (input.startAxis === 1)
    bends = [
      { x: a.x, y },
      { x: b.x, y },
    ];
  else
    bends = [
      { x, y: a.y },
      { x, y: b.y },
    ];
  return { points: [input.start, a, ...bends, b, input.end], label: { x, y }, labelWidth: 0 };
}

function visibleRoutes(inputs, base, rebaseRoute) {
  const visible = new Map();
  for (const input of inputs) {
    const existing = base?.get(input.id);
    if (existing) visible.set(input.id, rebaseRoute(existing, input));
    else visible.set(input.id, provisionalRoute(input));
  }
  return visible;
}

function useRoutingWorker({ documentKey, key, scene, routingRevision, dragging, ready }) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState(null);
  const [failure, setFailure] = useState(null);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  const serial = useRef(0);
  const next = useRef(null);
  const submit = useRef(null);

  useEffect(() => {
    let alive = true;
    let pending;
    let deadline;
    const stopWaiting = () => {
      clearTimeout(deadline);
      pending = undefined;
    };
    const reject = () => {
      if (!alive) return;
      stopWaiting();
      submit.current = null;
      worker.terminate();
      setFailure({ documentKey, attempt });
    };
    submit.current = () => {
      if (!alive || pending || !next.current) return;
      pending = next.current;
      deadline = setTimeout(reject, routeTimeout);
      try {
        worker.route(pending.payload);
      } catch {
        reject();
      }
    };
    const receive = (data) => {
      if (
        !alive ||
        !pending ||
        data?.revision !== pending.payload.revision ||
        data.documentKey !== documentKey
      )
        return;
      if (!Array.isArray(data.routes)) {
        reject();
        return;
      }
      const connection = { documentKey, key: pending.key, routes: new Map(data.routes) };
      cache.set(connection.key, connection.routes);
      stopWaiting();
      if (next.current?.key === connection.key) {
        next.current = null;
        setResult(connection);
      }
      submit.current?.();
    };
    const worker = createRoutingWorker({ receive, fail: reject });
    return () => {
      alive = false;
      stopWaiting();
      next.current = null;
      submit.current = null;
      worker.terminate();
    };
  }, [attempt, documentKey]);

  useEffect(() => {
    next.current =
      dragging || ready || !scene.inputs.length
        ? null
        : {
            key,
            payload: {
              documentKey,
              routingRevision,
              revision: ++serial.current,
              inputs: scene.inputs,
              boxes: scene.boxes,
            },
          };
    submit.current?.();
  }, [attempt, documentKey, dragging, key, ready, routingRevision, scene]);

  return {
    result: result?.documentKey === documentKey ? result : null,
    failed: failure?.documentKey === documentKey && failure.attempt === attempt,
    retry,
  };
}

export function useCanvasEdgeRoutes({
  edges,
  byId,
  members,
  labels,
  documentKey,
  dragging,
  routingRevision,
  mode,
  buildScene,
  rebaseRoute,
}) {
  const idle = useRef(null);
  const interaction = useMemo(() => {
    if (dragging && idle.current?.documentKey === documentKey) return idle.current;
    return null;
  }, [documentKey, dragging]);
  const routingEdges = useMemo(
    () => routingEdgesForDrag(edges, interaction?.scene),
    [edges, interaction],
  );
  const { pass, fail, content } = labels;
  const scene = useMemo(
    () => buildScene(routingEdges, byId, members, { pass, fail, content }, mode),
    [buildScene, byId, content, fail, members, mode, pass, routingEdges],
  );
  const key = useMemo(
    () =>
      dragging ? null : routingSceneKey(documentKey, routingRevision, scene.inputs, scene.boxes),
    [documentKey, dragging, routingRevision, scene],
  );
  const cached = key !== null ? cache.get(key) : undefined;
  const { result, failed, retry } = useRoutingWorker({
    documentKey,
    key,
    scene,
    routingRevision,
    dragging,
    ready: Boolean(cached),
  });
  const resolved = cached ?? (result?.key === key ? result.routes : undefined);
  const previous = idle.current?.documentKey === documentKey ? idle.current.routes : undefined;
  const base = interaction?.routes ?? resolved ?? previous ?? result?.routes;
  let routingState = "pending";
  if (!scene.inputs.length || resolved) routingState = "ready";
  else if (failed) routingState = "preview";
  else if (base) routingState = "updating";
  const routes = useMemo(
    () => (routingState === "pending" ? noRoutes : visibleRoutes(scene.inputs, base, rebaseRoute)),
    [base, rebaseRoute, routingState, scene.inputs],
  );
  if (!dragging) idle.current = { documentKey, scene, routes: base };
  return { connectedPorts: scene.connectedPorts, routes, routingState, retry };
}
