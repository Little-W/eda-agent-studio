import Svg, { G, Path, Rect } from "react-native-svg";
import type { SvgPathIconProps } from "./svg-path-icon";

const VIEW_BOX = "0 0 700 700";
const PINS_PATH = "M62 280H132 M568 280H638 M62 420H132 M568 420H638";
const CORE_PATH =
  "M262 100H438Q586 100 586 248V452Q586 600 438 600H262Q114 600 114 452V248Q114 100 262 100Z M172 352C172 289 211 258 274 252C347 245 387 230 433 198C450 186 466 183 483 191C512 205 528 242 528 302V359C528 452 459 519 356 519C246 519 172 460 172 365Z";
const EYES = [
  { x: 263, y: 322, width: 64, height: 96, radius: 32 },
  { x: 384, y: 302, width: 64, height: 96, radius: 32 },
] as const;

export interface EdaAgentIconProps extends SvgPathIconProps {
  accentColor?: string;
}

function escapeSvgAttribute(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
}

/** Returns the same mark as an SVG string for browser masks and generated artwork. */
export function createEdaAgentIconSvg(color = "currentColor", accentColor = color): string {
  const fill = escapeSvgAttribute(color);
  const accent = escapeSvgAttribute(accentColor);
  const eyes = EYES.map(
    ({ x, y, width, height, radius }) =>
      `<rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="${accent}"/>`,
  ).join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="700" viewBox="${VIEW_BOX}" fill="${fill}"><rect x="30" y="30" width="640" height="640" rx="145" fill="none" stroke="${fill}" stroke-width="25"/><g transform="translate(85 85) scale(.757)"><path d="${PINS_PATH}" fill="none" stroke="${fill}" stroke-width="60" stroke-linecap="round"/><path fill-rule="evenodd" d="${CORE_PATH}"/>${eyes}</g></svg>`;
}

export function EdaAgentIcon({
  size = 16,
  color = "currentColor",
  accentColor = color,
}: EdaAgentIconProps) {
  return (
    <Svg width={size} height={size} viewBox={VIEW_BOX} fill={color}>
      <Rect
        x={30}
        y={30}
        width={640}
        height={640}
        rx={145}
        fill="none"
        stroke={color}
        strokeWidth={25}
      />
      <G transform="translate(85 85) scale(.757)">
        <Path d={PINS_PATH} fill="none" stroke={color} strokeWidth={60} strokeLinecap="round" />
        <Path fillRule="evenodd" d={CORE_PATH} />
        {EYES.map(({ x, y, width, height, radius }) => (
          <Rect
            key={`${x}-${y}`}
            x={x}
            y={y}
            width={width}
            height={height}
            rx={radius}
            fill={accentColor}
          />
        ))}
      </G>
    </Svg>
  );
}
