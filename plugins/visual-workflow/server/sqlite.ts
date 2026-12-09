import { realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { Worker } from "node:worker_threads";

const workerCode = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(workerData.file, { readOnly: true, allowExtension: false });
try {
  db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF");
  const statement = db.prepare(workerData.sql);
  statement.setReadBigInts(true);
  const rows = [];
  let size = 0;
  let truncated = false;
  for (const row of statement.iterate(...workerData.args)) {
    const entry = JSON.stringify(row, (_, value) => {
      if (typeof value === "bigint") return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
      if (value instanceof Uint8Array) return { bytes: value.length };
      return value;
    });
    size += Buffer.byteLength(entry);
    if (rows.length >= 100 || size > 64 * 1024) { truncated = true; break; }
    rows.push(JSON.parse(entry));
  }
  parentPort.postMessage({ rows, truncated });
} finally {
  db.close();
}
`;

export async function readSqlite(input: {
  cwd: string;
  path: string;
  query: string;
  parameters: (string | number | null)[];
  signal: AbortSignal;
}) {
  input.signal.throwIfAborted();
  if (!/^\s*(SELECT|WITH)\b/i.test(input.query) || input.query.includes("\0")) {
    throw new Error("Use a SELECT query or a read-only WITH query");
  }
  const root = await realpath(input.cwd);
  const file = await realpath(resolve(root, input.path));
  const subpath = relative(root, file);
  if (
    !subpath ||
    subpath === ".." ||
    subpath.startsWith(`..${sep}`) ||
    isAbsolute(subpath) ||
    !(await stat(file)).isFile()
  ) {
    throw new Error("Choose a SQLite file inside the workflow workspace");
  }
  input.signal.throwIfAborted();
  return new Promise<{ rows: Record<string, unknown>[]; truncated: boolean }>((done, fail) => {
    const worker = new Worker(workerCode, {
      eval: true,
      workerData: { file, sql: input.query, args: input.parameters },
      resourceLimits: { maxOldGenerationSizeMb: 48, maxYoungGenerationSizeMb: 12 },
    });
    const release = () => {
      clearTimeout(timeout);
      input.signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      release();
      void worker.terminate();
      fail(input.signal.reason);
    };
    const timeout = setTimeout(() => {
      release();
      void worker.terminate();
      fail(new Error("SQLite query exceeded its time limit"));
    }, 3000);
    worker.once("message", (result) => {
      release();
      done(result);
    });
    worker.once("error", (error) => {
      release();
      fail(error);
    });
    worker.once("exit", (code) => {
      release();
      if (code) fail(new Error("SQLite query ended before returning a result"));
    });
    input.signal.addEventListener("abort", abort, { once: true });
  });
}
