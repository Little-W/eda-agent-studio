import { randomUUID } from "node:crypto";
import { link, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export async function afterSettled<T>(
  previous: Promise<unknown>,
  action: () => Promise<T>,
): Promise<T> {
  await Promise.allSettled([previous]);
  return action();
}

export async function writePrivateJson(file: string, data: unknown, overwrite = true) {
  return writePrivateFile(file, JSON.stringify(data), overwrite);
}

export async function writePrivateFile(file: string, data: string, overwrite = true) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  try {
    await writeFile(tmp, data, { mode: 0o600, flag: "wx" });
    if (overwrite) await rename(tmp, file);
    else await link(tmp, file);
  } finally {
    await rm(tmp, { force: true });
  }
}
