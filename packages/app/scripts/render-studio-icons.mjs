import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import sharp from "sharp";
import {
  canvasSvg,
  continuousSquarePath,
  MACOS_TILE_ON_CANVAS,
  WINDOWS_LINUX_TILE_ON_CANVAS,
} from "../../../assets/brand/icon-tile.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const pins = "M62 280H132 M568 280H638 M62 420H132 M568 420H638";
const core =
  "M262 100H438Q586 100 586 248V452Q586 600 438 600H262Q114 600 114 452V248Q114 100 262 100Z M172 352C172 289 211 258 274 252C347 245 387 230 433 198C450 186 466 183 483 191C512 205 528 242 528 302V359C528 452 459 519 356 519C246 519 172 460 172 365Z";
const dark = "#10181C";
const light = "#F2FFF8";
const green = "#67E6B5";

function mark(color = light, accent = green) {
  return `<g fill="${color}"><path d="${pins}" fill="none" stroke="${color}" stroke-width="60" stroke-linecap="round"/><path fill-rule="evenodd" d="${core}"/><rect x="263" y="322" width="64" height="96" rx="32" fill="${accent}"/><rect x="384" y="302" width="64" height="96" rx="32" fill="${accent}"/></g>`;
}
function svg({ background = "none", color = light, accent = green, scale = 1 } = {}) {
  const inset = 350 * (1 - scale);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="700" viewBox="0 0 700 700"><rect width="700" height="700" fill="${background}"/><g transform="translate(${inset} ${inset}) scale(${scale})">${mark(color, accent)}</g></svg>`;
}
async function output(file, data) {
  const target = path.join(root, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, data);
}
async function png(source, size) {
  return sharp(Buffer.from(source)).resize(size, size).png().toBuffer();
}
async function writePng(file, source, size) {
  await output(file, await png(source, size));
}

function tile({
  coverage = WINDOWS_LINUX_TILE_ON_CANVAS,
  background = dark,
  color = light,
  accent = green,
  badge = "",
} = {}) {
  return canvasSvg(
    coverage,
    `<path d="${continuousSquarePath(0)}" fill="${background}"/><g transform="translate(87.5 87.5) scale(.75)">${mark(color, accent)}</g>${badge}`,
  );
}
const icon = tile();
const macIcon = tile({ coverage: MACOS_TILE_ON_CANVAS });
const nativeIcon = svg({ background: dark, scale: 0.82 });
const transparent = svg();
const adaptive = svg({ scale: 0.72 });
const mono = svg({ color: "#FFFFFF", accent: "#FFFFFF", scale: 0.72 });
const app = "packages/app/assets/images/";
const desktop = "packages/desktop/assets/";
const publicDir = "packages/app/public/";
for (const [file, source, size] of [
  [app + "icon.png", nativeIcon, 1024],
  [app + "splash-icon.png", transparent, 1024],
  [app + "android-icon-foreground.png", adaptive, 1024],
  [app + "android-icon-monochrome.png", mono, 1024],
  [app + "notification-icon.png", mono, 96],
  [desktop + "icon.png", icon, 512],
  [desktop + "icon-dev.png", macIcon, 1024],
  ...[32, 64, 128, 256].map((pixels) => [
    desktop + (pixels === 256 ? "128x128@2x.png" : pixels + "x" + pixels + ".png"),
    icon,
    pixels,
  ]),
  [publicDir + "apple-touch-icon.png", nativeIcon, 180],
  [publicDir + "pwa-icon-192.png", icon, 192],
  [publicDir + "pwa-icon-512.png", icon, 512],
  [publicDir + "pwa-icon-maskable-192.png", svg({ background: dark, scale: 0.75 }), 192],
  [publicDir + "pwa-icon-maskable-512.png", svg({ background: dark, scale: 0.75 }), 512],
])
  await writePng(file, source, size);

for (const theme of ["dark", "light"]) {
  const background = theme === "dark" ? dark : light;
  const color = theme === "dark" ? light : "#172529";
  for (const status of ["", "running", "attention"]) {
    const defaultAccent = theme === "dark" ? green : "#15945F";
    const statusColor = status === "attention" ? "#FF806B" : defaultAccent;
    const badge = status
      ? `<circle cx="565" cy="135" r="52" fill="${statusColor}" stroke="${background}" stroke-width="24"/>`
      : "";
    const source = tile({ background, color, accent: statusColor, badge });
    const name = `favicon-${theme}${status ? `-${status}` : ""}`;
    await output(app + name + ".svg", source);
    await writePng(app + name + ".png", source, 48);
    if (theme === "dark" && !status) {
      await writePng(app + "favicon.png", source, 48);
      await writePng(publicDir + "favicon.png", source, 48);
    }
  }
}
const symbol = svg({ scale: 0.75 });
await output(app + "Paseo.icon/Assets/eda-agent-symbol.svg", symbol);
await output(desktop + "icon.icon/Assets/eda-agent-symbol.svg", symbol);

async function ico(source) {
  const sizes = [256, 128, 64, 48, 32, 16];
  const images = await Promise.all(sizes.map((size) => png(source, size)));
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  for (let i = 0; i < sizes.length; i++) {
    const pos = 6 + i * 16;
    header[pos] = sizes[i] === 256 ? 0 : sizes[i];
    header[pos + 1] = header[pos];
    header.writeUInt16LE(1, pos + 4);
    header.writeUInt16LE(32, pos + 6);
    header.writeUInt32LE(images[i].length, pos + 8);
    header.writeUInt32LE(offset, pos + 12);
    offset += images[i].length;
  }
  return Buffer.concat([header, ...images]);
}
await output(desktop + "icon.ico", await ico(icon));
await output(publicDir + "favicon.ico", await ico(icon));
const chunks = [];
for (const [type, size] of [
  ["icp4", 16],
  ["icp5", 32],
  ["icp6", 64],
  ["ic07", 128],
  ["ic08", 256],
  ["ic09", 512],
  ["ic10", 1024],
]) {
  const data = await png(macIcon, size);
  const header = Buffer.alloc(8);
  header.write(type);
  header.writeUInt32BE(data.length + 8, 4);
  chunks.push(header, data);
}
const icnsHeader = Buffer.alloc(8);
icnsHeader.write("icns");
icnsHeader.writeUInt32BE(8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0), 4);
await output(desktop + "icon.icns", Buffer.concat([icnsHeader, ...chunks]));
