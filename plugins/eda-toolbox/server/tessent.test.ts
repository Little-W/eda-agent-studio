import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { generateTessent } from "./tessent.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function createFlow() {
  const cwd = await mkdtemp(join(tmpdir(), "tessent flow "));
  directories.push(cwd);
  const project = {
    id: "chip",
    revision: 1,
    workspace: cwd,
    root: cwd,
    rtlRoot: cwd,
    design: { top: "chip" },
    toolbox: {},
  };
  const bundle = await generateTessent(project, {
    cwd,
    directory: join(cwd, "generated"),
    settings: {},
  });
  const run = (stage: string, tools: Record<string, string> = {}) =>
    spawnSync("bash", ["run.sh", stage], {
      cwd: bundle.flowDirectory,
      encoding: "utf8",
      env: { ...process.env, TCLSH_BIN: "tclsh", TESSENT_BIN: "false", ...tools },
    });
  return { bundle, flow: bundle.flowDirectory, run };
}

test("an executable that exits zero without evaluating the generated Tcl fails the stage", async () => {
  const { run } = await createFlow();
  expect(run("list").status).toBe(0);
  expect(run("mbist_plan", { TESSENT_BIN: "true" }).status).not.toBe(0);
});

test("DC handoff checks insertion identity, top module and completeness before EDT reads the netlist", async () => {
  const { flow, run } = await createFlow();
  const mapped = join(flow, "results/chip.rtl_mbist.mapped.v");
  const output = join(flow, "output");
  await Promise.all(["results", "tsdb_outdir", "output"].map((dir) => mkdir(join(flow, dir))));
  expect(run("accept_dc_mbist").status).toBe(1);
  await writeFile(join(output, ".mbist.receipt"), "chip rtl_mbist {} {}\n");
  await writeFile(mapped, "// module chip; endmodule\nmodule wrong; endmodule\n");
  expect(run("accept_dc_mbist").status).toBe(1);
  await writeFile(mapped, "module chip;\n");
  expect(run("accept_dc_mbist").status).toBe(1);
  const validNetlist = "module\nchip; wire net; /* module other */\nendmodule\n";
  await writeFile(mapped, validNetlist);
  const accepted = run("accept_dc_mbist");
  expect(accepted.stdout + accepted.stderr).toContain("Registered rtl_mbist");
  expect(accepted.status).toBe(0);
  expect(await readFile(join(output, ".dc_mbist.receipt"), "utf8")).toMatch(/[0-9a-f]{64}/);
  await writeFile(mapped, "module chip; wire changed; endmodule\n");
  await writeFile(join(flow, "tcl-tessent"), '#!/bin/bash\nexec tclsh "${!#}"\n', { mode: 0o700 });
  const changed = run("edt_plan", { TESSENT_BIN: join(flow, "tcl-tessent") });
  expect(changed.status).toBe(1);
  expect(changed.stderr).toContain("Stage dc_mbist input has changed");
  await writeFile(mapped, validNetlist);
  await writeFile(join(output, ".mbist.receipt"), "chip rtl_mbist {} {} replacement {}\n");
  const stale = run("edt_plan", { TESSENT_BIN: join(flow, "tcl-tessent") });
  expect(stale.status).toBe(1);
  expect(stale.stderr).toContain("repeat dc_mbist");
});

test.each(["ok", "empty", "missing_patterns", "missing_coverage", "exit_failure"])(
  "ATPG output registration with %s tool results",
  async (mode) => {
    const { flow, bundle, run } = await createFlow();
    expect(bundle.tessentStages.find((stage) => stage.id === "edt")?.requiresAnyOf).toEqual([
      "dc_mbist",
      "accept_dc_mbist",
    ]);
    expect(
      bundle.tessentStages.find((stage) => stage.id === "atpg_post_ac")?.requiresAnyOf,
    ).toEqual(["post_import"]);
    const scan = join(flow, "output/scan/chip_scan.v");
    await mkdir(join(flow, "output/scan"), { recursive: true });
    await mkdir(join(flow, "tsdb_outdir"));
    const tcl = join(flow, "tcl-tessent");
    const toolExit = mode === "exit_failure" ? "exit 7" : "exit 0";
    await writeFile(tcl, '#!/bin/bash\ntclsh "${!#}" || exit $?\n' + toolExit + "\n", {
      mode: 0o700,
    });
    await writeFile(scan, "module chip; endmodule\n");
    const tools = { TESSENT_BIN: tcl };
    expect(run("atpg_dc", tools).status).toBe(1);
    const sha = createHash("sha256")
      .update(await readFile(scan))
      .digest("hex");
    await writeFile(join(flow, "output/.scan.receipt"), `chip gate_scan {${scan}} ${sha}\n`);
    await writeFile(
      join(flow, "config/local.tcl"),
      `
foreach cmd {set_context set_tsdb_output_directory open_tsdb read_design set_current_design set_current_mode import_scan_mode set_system_mode set_fault_type add_faults create_patterns write_tsdb_data} {
    proc $cmd {args} {}
}
proc write_result {file contents} {
    set f [open $file w]
    puts -nonewline $f $contents
    close $f
}
foreach cmd {report_drc_rules report_clocks} {
    proc $cmd {args} {write_result [lindex $args end] "report"}
}
proc report_statistics {args} {
    write_result [lindex $args end] "${mode === "missing_coverage" ? "report header" : "test_coverage 95%"}"
}
proc write_patterns {file args} {
    if {[file extension $file] eq ".stil"} {
        write_result $file {STIL 1.0;
${mode === "missing_patterns" ? "// Pattern example" : 'Pattern "sample" { V { si = 0; } }'}}
    } else {
        write_result $file ${mode === "empty" ? "{}" : "{module bench; endmodule}"}
    }
}
`,
    );
    const result = run("atpg_dc", tools);
    const receipt = join(flow, "output/.atpg_dc.receipt");
    if (mode === "ok") {
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(await readFile(receipt, "utf8")).toContain("patterns.stil");
    } else {
      expect(result.status).toBe(mode === "exit_failure" ? 7 : 1);
      await expect(readFile(receipt)).rejects.toMatchObject({ code: "ENOENT" });
    }
  },
);

test("the generated DC-to-Tessent driver uses the scan checkpoint and verifies new ATPG results", async () => {
  const { defaultEdaProject, generateBundle } = await import("./project.js");
  const cwd = await mkdtemp(join(tmpdir(), "scan to atpg "));
  directories.push(cwd);
  const project = defaultEdaProject(cwd);
  project.targetLibraries = ["std.db"];
  project.toolbox.source_files = ["top.sv"];
  Object.assign(project.toolbox.modules, { scan: true, atpg: true });
  Object.assign(project.toolbox.scan, {
    port_mode: "existing",
    scan_enable: "scan_en_n",
    enable_active_state: 0,
    ports: [{ input: "si", output: "so" }],
  });
  Object.assign(project.toolbox.atpg, { backend: "tessent", cell_models: ["cells.tcelllib"] });
  await Promise.all([
    writeFile(join(cwd, "std.db"), "test library"),
    writeFile(join(cwd, "top.sv"), "module top(input clk, si, scan_en_n, output so); endmodule"),
    writeFile(join(cwd, "cells.tcelllib"), "test cell model"),
  ]);
  const bundle = await generateBundle(project);
  const flow = bundle.flowDirectory;
  const driver = join(flow, "agent_atpg.tcl");
  const invoke = (path: string) => spawnSync("tclsh", [path], { cwd: flow, encoding: "utf8" });
  expect(invoke(driver).status).toBe(1);
  await mkdir(join(flow, "mapped_scan"));
  await writeFile(join(flow, "mapped_scan/netlist.v"), "module top; endmodule");
  await writeFile(
    join(flow, "mapped_scan/design.spf"),
    'ScanChain "c1" {ScanLength 1; ScanIn "si"; ScanOut "so"; ScanMasterClock "clk";}',
  );
  const shell = join(flow, "atpg-test.tcl");
  await writeFile(
    shell,
    `
foreach cmd {set_context read_cell_library read_verilog set_current_design add_black_boxes add_clocks add_scan_groups add_scan_chains set_system_mode set_fault_type set_abort_limit add_faults create_patterns} {
    proc $cmd {args} {}
}
proc report_scan_chains {op path} {set f [open $path w]; puts $f "Number of scan chains: 1"; close $f}
proc report_statistics {op path} {set f [open $path w]; puts $f "test_coverage 96.4%"; close $f}
proc write_patterns {path args} {
    set f [open $path w]
    puts $f {STIL 1.0; Pattern "pat" { V { si = 0; } }}
    close $f
}
source agent_atpg.tcl
`,
  );
  const result = invoke(shell);
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(await readFile(join(flow, "agent_scan.testproc"), "utf8")).toContain("force scan_en_n 0");
  const retry = invoke(shell);
  expect(retry.status).toBe(1);
  expect(retry.stderr).toContain("Archive the previous ATPG result");
});
