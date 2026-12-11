import {
  useCallback,
  useMemo,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent,
  type ReactElement,
} from "react";
import type { WorkflowNodeInteractionProps } from "./workflow-node-interaction.types.js";

interface ActivePointer {
  id: number;
  x: number;
  y: number;
  captured: boolean;
  moved: boolean;
}

export function WorkflowNodeInteractionDom({
  id,
  testID,
  enabled,
  zoom,
  style,
  children,
  onActivate,
  onDragStart,
  onDrag,
  onDragEnd,
}: WorkflowNodeInteractionProps): ReactElement {
  const activePointer = useRef<ActivePointer | null>(null);
  const suppressClick = useRef(false);
  const frameStyle = useMemo(
    () => ({
      ...style,
      borderStyle: "solid" as const,
      boxSizing: "border-box" as const,
      display: "flex" as const,
      flexDirection: "column" as const,
    }),
    [style],
  );
  const pointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      if (!enabled || event.button !== 0 || !event.isPrimary) return;
      suppressClick.current = false;
      activePointer.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        captured: false,
        moved: false,
      };
    },
    [enabled],
  );
  const pointerMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const pointer = activePointer.current;
      if (!pointer || pointer.id !== event.pointerId) return;
      const dx = event.clientX - pointer.x;
      const dy = event.clientY - pointer.y;
      if (!pointer.moved && Math.hypot(dx, dy) <= 5) return;
      event.preventDefault();
      if (!pointer.captured) {
        onDragStart(id);
        if (typeof event.currentTarget.setPointerCapture === "function") {
          event.currentTarget.setPointerCapture(event.pointerId);
        }
        pointer.captured = true;
      }
      pointer.moved = true;
      onDrag(id, dx / zoom, dy / zoom);
    },
    [id, onDrag, onDragStart, zoom],
  );
  const pointerEnd = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      const pointer = activePointer.current;
      if (!pointer || pointer.id !== event.pointerId) return;
      activePointer.current = null;
      suppressClick.current = pointer.moved;
      if (
        pointer.captured &&
        typeof event.currentTarget.hasPointerCapture === "function" &&
        event.currentTarget.hasPointerCapture(event.pointerId)
      ) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (pointer.captured) onDragEnd(id);
    },
    [id, onDragEnd],
  );
  const clickCapture = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (suppressClick.current) {
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      onActivate(id);
    },
    [id, onActivate],
  );
  return (
    <div
      aria-label={enabled ? "Drag workflow node to reposition" : undefined}
      data-testid={testID}
      onClickCapture={clickCapture}
      onPointerCancel={pointerEnd}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerEnd}
      style={frameStyle}
    >
      {children}
    </div>
  );
}
