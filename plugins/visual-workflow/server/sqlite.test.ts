import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, onTestFinished, test } from "vitest";
import { readSqlite } from "./sqlite.js";

test("a workflow role can query rows without modifying its SQLite source", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "paseo-workflow-sqlite-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, [
    "-e",
    `
    const db = new (require("node:sqlite").DatabaseSync)(process.argv[1]);
    db.exec("create table data(value text); insert into data values ('available');");
    db.close();
  `,
    join(cwd, "source.db"),
  ]);
  const input = { cwd, path: "source.db", parameters: [], signal: new AbortController().signal };
  expect(await readSqlite({ ...input, query: "SELECT value from data" })).toEqual({
    rows: [{ value: "available" }],
    truncated: false,
  });
  await expect(
    readSqlite({ ...input, query: "WITH target AS (SELECT 1) DELETE FROM data" }),
  ).rejects.toThrow(/readonly|read-only/i);
  expect(
    await readSqlite({
      ...input,
      query: "SELECT value from data WHERE value = ?",
      parameters: ["missing"],
    }),
  ).toEqual({ rows: [], truncated: false });
});
