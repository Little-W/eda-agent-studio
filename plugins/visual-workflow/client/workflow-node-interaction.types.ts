import type { ReactNode } from "react";

export interface WorkflowNodeFrameStyle {
  position: "absolute";
  width: number;
  height: number;
  borderRadius: number;
  overflow: "hidden";
  left: number;
  top: number;
  borderColor: string;
  borderWidth: number;
  backgroundColor: string;
}

export interface WorkflowNodeInteractionProps {
  id: string;
  testID: string;
  enabled: boolean;
  zoom: number;
  style: WorkflowNodeFrameStyle;
  children: ReactNode;
  onActivate(id: string): void;
  onDragStart(id: string): void;
  onDrag(id: string, dx: number, dy: number): void;
  onDragEnd(id: string): void;
}
