import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

const maxBytes = 64 * 1024;

export async function readWorkflowPrompt(cwd: string, path: string): Promise<string> {
  const root = await realpath(cwd);
  const file = await realpath(resolve(root, path)).catch((error: unknown) => {
    throw new Error("The role prompt file could not be opened in the selected workspace.", {
      cause: error,
    });
  });
  const subpath = relative(root, file);
  if (!subpath || subpath === ".." || subpath.startsWith(`..${sep}`) || isAbsolute(subpath)) {
    throw new Error("Choose a role prompt file inside the workflow workspace.");
  }
  const handle = await open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    if (!(await handle.stat()).isFile()) throw new Error("Choose a regular role prompt file.");
    const buffer = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > maxBytes) throw new Error("The role prompt file exceeds 64 KiB.");
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead)).trim();
  } finally {
    await handle.close();
  }
}
