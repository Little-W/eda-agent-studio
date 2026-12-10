import { useSettings } from "@getpaseo/plugin/client";
import { useCallback, useRef, useState } from "react";
import { type LaneWidth, workflowBoardSettings } from "../shared/workflow-board-settings.js";

export const laneWidthNames: Record<LaneWidth, string> = {
  narrow: "Narrow",
  default: "Default",
  wide: "Wide",
};

export function useWorkflowLaneWidth() {
  const settings = useSettings(workflowBoardSettings);
  const [pending, setPending] = useState<LaneWidth>();
  const writing = useRef(false);
  const setWidth = useCallback(
    async (laneWidth: LaneWidth) => {
      if (settings.status !== "ready" || writing.current || settings.values.laneWidth === laneWidth)
        return;
      writing.current = true;
      setPending(laneWidth);
      try {
        await settings.save({ laneWidth }, settings.revision);
      } finally {
        writing.current = false;
        setPending(undefined);
      }
    },
    [settings],
  );
  const retry = useCallback(() => {
    void settings.reload();
  }, [settings]);
  const recover = useCallback(() => {
    void settings.reset();
  }, [settings]);
  return {
    width: pending ?? (settings.status === "ready" ? settings.values.laneWidth : "default"),
    disabled: pending !== undefined || settings.saving || settings.status !== "ready",
    error:
      settings.status === "error" || settings.status === "invalid"
        ? settings.error
        : settings.saveError,
    invalid: settings.status === "invalid",
    setWidth,
    retry,
    recover,
  } as const;
}
