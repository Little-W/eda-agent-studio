import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useState } from "react";
import { workbenchHtml } from "./generated/dsh-workbench.gen.js";

type Colors = PluginScreenProps["theme"]["colors"];

export function themedWorkbenchDocument(colors: Colors) {
  const properties = Object.entries(colors)
    .filter(([key, value]) => /^[a-z][a-z0-9]*$/i.test(key) && !/[;{}<>]/.test(value))
    .map(([key, value]) => `--paseo-${key}:${value}`)
    .join(";");
  return workbenchHtml.replace("/* initial-workbench-theme */", () => `:root{${properties}}`);
}

export function useWorkbenchFrameDocument(colors: Colors) {
  // Changing the HTML reloads the frame. Theme messages update the mounted editor.
  const [html] = useState(() => themedWorkbenchDocument(colors));
  return html;
}
