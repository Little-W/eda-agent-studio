import { useMemo } from "react";
import agentMarkSvg from "../../../app/assets/images/eda-agent-symbol.svg?raw";

export function AgentCoreMark({ size = 14, className }: { size?: number; className?: string }) {
  const style = useMemo(() => ({ width: size, height: size }), [size]);
  const svgMarkup = useMemo(() => ({ __html: agentMarkSvg }), []);
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 [&>svg]:h-full [&>svg]:w-full ${className ?? ""}`}
      style={style}
      dangerouslySetInnerHTML={svgMarkup}
    />
  );
}
