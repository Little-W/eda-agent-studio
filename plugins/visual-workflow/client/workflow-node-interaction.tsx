import { useMemo, type ReactElement } from "react";
import { PanResponder, Platform, View } from "react-native";
import type { WorkflowNodeInteractionProps } from "./workflow-node-interaction.types.js";
import { WorkflowNodeInteractionDom } from "./workflow-node-interaction.dom.js";

export function WorkflowNodeInteraction({
  id,
  testID,
  enabled,
  zoom,
  style,
  children,
  onDragStart,
  onDrag,
  onDragEnd,
  onActivate,
}: WorkflowNodeInteractionProps): ReactElement {
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onMoveShouldSetPanResponder: (_event, gesture) =>
          enabled && Math.hypot(gesture.dx, gesture.dy) > 5,
        onMoveShouldSetPanResponderCapture: (_event, gesture) =>
          enabled && Math.hypot(gesture.dx, gesture.dy) > 5,
        onPanResponderGrant: () => onDragStart(id),
        onPanResponderMove: (_event, gesture) => onDrag(id, gesture.dx / zoom, gesture.dy / zoom),
        onPanResponderRelease: () => onDragEnd(id),
        onPanResponderTerminate: () => onDragEnd(id),
      }),
    [enabled, id, onDrag, onDragEnd, onDragStart, zoom],
  );
  if (Platform.OS === "web") {
    return (
      <WorkflowNodeInteractionDom
        id={id}
        testID={testID}
        enabled={enabled}
        zoom={zoom}
        style={style}
        onActivate={onActivate}
        onDragStart={onDragStart}
        onDrag={onDrag}
        onDragEnd={onDragEnd}
      >
        {children}
      </WorkflowNodeInteractionDom>
    );
  }
  return (
    <View {...(enabled ? responder.panHandlers : {})} testID={testID} style={style}>
      {children}
    </View>
  );
}
