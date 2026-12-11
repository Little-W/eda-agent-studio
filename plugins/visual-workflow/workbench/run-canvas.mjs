import React, { useCallback, useMemo, useRef } from "react";

const ignore = () => {};
const highlights = [];

export function RunCanvas({ component, graph, copy, nodeStates, selected, select }) {
  const snapshot = useRef(graph).current;
  const initialStates = useRef(nodeStates).current;
  const positioned = useRef(false);
  const canvas = useMemo(() => component.flowToCanvas(snapshot), [component, snapshot]);
  const onInit = useCallback(
    ({ focusNode }) => {
      if (positioned.current) return;
      for (const status of ["running", "question", "permission", "paused", "interrupted", "fail"]) {
        const matches = ({ id }) => initialStates?.[id]?.status === status;
        const target =
          canvas.nodes.find((node) => node.kind !== "proxy" && matches(node)) ??
          canvas.nodes.find(matches);
        if (target && focusNode(target.id)) {
          positioned.current = true;
          return;
        }
      }
      const start = canvas.nodes.find(({ kind }) => kind === "start") ?? canvas.nodes[0];
      positioned.current = Boolean(start && focusNode(start.id));
    },
    [canvas.nodes, initialStates],
  );
  return React.createElement(
    "div",
    { className: "wf-root paseo-run-canvas", "data-run-canvas-id": snapshot.id },
    React.createElement(component.GraphCanvas, {
      documentKey: snapshot.id,
      nodes: canvas.nodes,
      edges: canvas.edges,
      mode: snapshot.mode,
      copy,
      selectedNode: selected,
      runStatusByNode: nodeStates,
      highlightedNodeIds: highlights,
      readOnly: true,
      runPreview: true,
      onNodeSelect: select,
      onEdgeSelect: ignore,
      onPaneClick: ignore,
      onInit,
      fitLabel: copy.previewFit,
      zoomInLabel: copy.zoomIn,
      zoomOutLabel: copy.zoomOut,
      emptyHint: copy.emptyHint,
    }),
  );
}
