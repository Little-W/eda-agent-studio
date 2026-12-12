import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { Platform, type ViewProps, type ViewStyle } from "react-native";

interface Divider {
  width: number;
  minimum: number;
  maximum: number;
  start(x: number): void;
  move(x: number): void;
  end(x: number): void;
  cancel(): void;
  set(width: number): void;
  reset(): void;
  highlight(active: boolean): void;
}

export const resizeCursor =
  Platform.OS === "web"
    ? ({ cursor: "col-resize", touchAction: "none", userSelect: "none" } as unknown as ViewStyle)
    : undefined;

export function webDivider(actions: Divider): ViewProps {
  if (Platform.OS !== "web") return {};
  const { minimum, maximum, width, reset, highlight } = actions;
  return {
    role: "separator",
    tabIndex: 0,
    "aria-orientation": "vertical",
    "aria-valuemin": minimum,
    "aria-valuemax": maximum,
    "aria-valuenow": width,
    onPointerEnter: () => highlight(true),
    onPointerLeave: () => highlight(false),
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0 || !event.isPrimary) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      actions.start(event.clientX);
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) actions.move(event.clientX);
    },
    onPointerUp(event: PointerEvent<HTMLElement>) {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) actions.end(event.clientX);
    },
    onLostPointerCapture: actions.cancel,
    onMouseDown(event: MouseEvent) {
      if (event.button === 0 && event.detail === 2) reset();
    },
    onKeyDown(event: KeyboardEvent) {
      const step = event.shiftKey ? 48 : 12;
      const positions: Record<string, number> = {
        ArrowLeft: width - step,
        ArrowRight: width + step,
        Home: minimum,
        End: maximum,
      };
      if (event.key === "Enter") reset();
      else if (Object.hasOwn(positions, event.key)) actions.set(positions[event.key]!);
      else return;
      event.preventDefault();
      event.stopPropagation();
    },
  } as unknown as ViewProps;
}
