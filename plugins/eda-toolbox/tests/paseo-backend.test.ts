import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import contribute from "../index.server.js";
import { parseReportHref } from "../shared/report-link.js";
import { versionName, type ReportFile } from "../shared/reports.js";

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "paseo-eda-backend-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

type Handler = (input: unknown, context: unknown) => Promise<unknown>;
async function backend(t: TestContext, enableJobs = true) {
  const root = await fixture(t);
  const workspace = join(root, "workspace");
  const second = join(root, "other");
  const alias = join(root, "workspace-alias");
  const checkout = join(root, "checkout");
  const dataDirectory = join(root, "plugin-data", "eda-toolbox");
  await Promise.all([mkdir(workspace), mkdir(second), mkdir(checkout)]);
  await symlink(workspace, alias, "junction");

  const handlers = new Map<string, Handler>();
  const catalog = [
    { projectId: "paseo-chip", projectRootPath: workspace, projectDisplayName: "Chip" },
    { projectId: "paseo-other", projectRootPath: second, projectDisplayName: "Other" },
  ];
  type Descriptor = (typeof catalog)[number];
  let catalogWatcher: ((event: { kind: "upsert"; project: Descriptor }) => void) | undefined;
  function publishProject(project: Descriptor) {
    const position = catalog.findIndex((entry) => entry.projectId === project.projectId);
    if (position < 0) catalog.push(project);
    else catalog[position] = project;
    catalogWatcher?.({ kind: "upsert", project });
  }
  const api = {
    projects: {
      list: async () => ({ projects: catalog }),
      subscribe: (handler: NonNullable<typeof catalogWatcher>) => {
        catalogWatcher = handler;
        return () => {
          catalogWatcher = undefined;
        };
      },
    },
    workspaces: {
      ref: (id: string) => ({
        refresh: async () => ({
          id,
          title: "Workspace session",
          projectId: id === "other" ? "paseo-other" : "paseo-chip",
          projectRootPath: id === "other" ? second : workspace,
          projectDisplayName: id === "other" ? "Other" : "Chip",
          workspaceDirectory: { alias, other: second, checkout }[id] ?? workspace,
        }),
      }),
    },
    agents: {
      ref: () => ({
        refresh: async () => ({
          agent: { workspaceId: "main", labels: { "visual-workflow/run": "agent-run" } },
        }),
      }),
    },
  };
  let open;
  const close = contribute({
    dataDirectory,
    handle(contract, run) {
      handlers.set(contract.name, async (input, context) =>
        contract.output.parse(await run(contract.input.parse(input), context)),
      );
    },
    addHook(name, handler) {
      if (name === "agent.open.before") open = handler;
    },
    notifications: { send: async () => {} },
    registerSettings: () => ({
      read: async () => ({
        status: "ready",
        values: {
          commands: { iverilog: process.execPath },
          agentTools: enableJobs,
          maxConcurrent: 2,
        },
      }),
    }),
  } as Parameters<typeof contribute>[0]);
  t.after(close);
  async function rpc(method: string, input: unknown) {
    const handler = handlers.get(method);
    assert.ok(handler, method);
    return handler(input, { paseo: api });
  }
  const agentTools = async () =>
    (await open({ request: { purpose: "interactive", tools: [] } })).tools;
  return { root, workspace, checkout, second, dataDirectory, rpc, api, agentTools, publishProject };
}

test("list is read-only and concurrent synchronization preserves archived project IDs", async (t) => {
  const { dataDirectory, rpc, workspace } = await backend(t);
  await mkdir(join(workspace, "rtl"));
  const file = join(dataDirectory, "eda-projects.json");
  const list = () => rpc("eda.projects", { workspaceId: "main", command: { action: "list" } });
  const sync = (workspaceId: string) =>
    rpc("eda.projects", { command: { action: "sync_workspace", workspaceId } });
  assert.deepEqual(await list(), []);
  await assert.rejects(access(file), { code: "ENOENT" });
  const concurrent = await Promise.all(["main", "checkout", "alias", "checkout"].map(sync));
  assert.equal(concurrent.filter((item) => item.created).length, 1);
  const [project] = await list();
  assert.equal(project.name, "Chip");
  assert.equal(project.paseoProjectId, "paseo-chip");
  assert.equal(project.design.top, "top");
  assert.equal(project.design.clock, "clk");
  assert.equal(project.description, "");
  assert.equal(project.root, workspace);
  assert.equal(project.workspace, workspace);
  assert.equal(project.rtlRoot, workspace);
  assert.deepEqual(project.targetLibraries, []);
  assert.deepEqual(project.toolbox.source_files, []);
  assert.ok(concurrent.every((item) => item.project.id === project.id));

  const archive = (archived: boolean) =>
    rpc("eda.projects", { command: { action: "archive", projectId: project.id, archived } });
  await archive(true);
  const beforeList = await readFile(file, "utf8");
  assert.ok((await list())[0].archived);
  assert.equal(await readFile(file, "utf8"), beforeList);
  const archived = await sync("alias");
  assert.equal(archived.created, false);
  assert.equal(archived.project.id, project.id);
  assert.equal(archived.project.archived, true);
  assert.equal((await list()).length, 1);

  await archive(false);
  assert.equal((await sync("main")).project.archived, false);
  assert.equal((await list()).length, 1);
});

test("catalog synchronization starts on demand and watches projects without workspaces", async (t) => {
  const { rpc, root, publishProject } = await backend(t);
  const projects = (action: string) => rpc("eda.projects", { command: { action } });
  assert.deepEqual(await projects("list"), []);
  assert.deepEqual(await projects("sync_catalog"), { synced: true });
  assert.equal((await projects("list")).length, 2);
  const folder = join(root, "no-workspace");
  await mkdir(folder);
  publishProject({
    projectId: "paseo-empty",
    projectRootPath: folder,
    projectDisplayName: "Added",
  });
  let mirrored;
  for (let attempt = 0; attempt < 40; attempt++) {
    mirrored = (await projects("list")).find(
      ({ paseoProjectId }) => paseoProjectId === "paseo-empty",
    );
    if (mirrored) break;
    await setTimeout(25);
  }
  assert.ok(mirrored);
  assert.equal(mirrored.root, folder);
  assert.equal(mirrored.description, "");
  assert.deepEqual(mirrored.toolbox.source_files, []);
});

test("synchronization reuses a saved project in its shared directory", async (t) => {
  const { rpc, workspace } = await backend(t);
  const create = (workspaceId: string, name: string) =>
    rpc("eda.projects", { workspaceId, command: { action: "create", root: workspace, name } });
  const sharedRoot = await create("other", "Uses sources from another folder");
  const exact = await create("main", "Workspace's own project");
  await rpc("eda.projects", {
    command: { action: "archive", projectId: exact.id, archived: true },
  });
  const result = await rpc("eda.projects", {
    command: { action: "sync_workspace", workspaceId: "alias" },
  });
  assert.equal(result.project.id, exact.id);
  assert.equal(result.project.archived, true);
  assert.notEqual(result.project.id, sharedRoot.id);
});

test("an agent configures the shared project and generates from a separate checkout without an ID", async (t) => {
  const { workspace, checkout, second, rpc, api, agentTools } = await backend(t, false);
  const tools = await agentTools();
  assert.ok(tools.some(({ name }) => name === "eda_project_generate_flow"));
  assert.ok(!tools.some(({ name }) => name === "eda_run"));
  const run = async (name: string, input: object, workspaceId = "checkout", cwd = checkout) => {
    const tool = tools.find((item) => item.name === name);
    assert.ok(tool);
    return tool.execute(tool.input.parse(input), {
      agent: { id: "agent", workspaceId, cwd },
      paseo: api,
      signal: AbortSignal.timeout(15_000),
    });
  };
  const get = await run("eda_project_get", {});
  assert.equal(get.isError, undefined, get.text);
  const current = get.structuredContent;
  assert.equal(current.project.root, workspace);
  assert.equal(current.workspaceDirectory, checkout);
  const read = await run("eda_project_flow_config", { action: "read", page: "rtl" });
  assert.equal(read.isError, undefined, read.text);
  assert.equal(read.structuredContent.projectId, current.project.id);
  await writeFile(join(workspace, "arbiter.v"), "module arbiter(input clk); endmodule\n");
  await writeFile(join(workspace, "cells.db"), "fixture library\n");
  const changes = {
    design: { top: "arbiter", periodNs: 8 },
    targetLibraries: ["cells.db"],
    toolbox: {
      language: "verilog",
      source_files: ["arbiter.v"],
      modules: { scan: true },
      scan: { chain_count: 2 },
    },
  };
  const config = (input: object) => run("eda_project_flow_config", input);
  const validation = await config({ action: "validate", changes });
  assert.equal(validation.structuredContent.valid, true, validation.text);
  const saved = await config({
    action: "save",
    expectedRevision: read.structuredContent.revision,
    changes,
  });
  assert.equal(saved.structuredContent.valid, true, saved.text);
  const main = await rpc("eda.projects", {
    workspaceId: "main",
    command: { action: "sync_workspace", workspaceId: "main" },
  });
  assert.equal(main.project.id, current.project.id);
  assert.equal(main.project.design.top, "arbiter");
  assert.equal(main.project.toolbox.scan.chain_count, 2);
  const generated = await run("eda_project_generate_flow", { flowStage: "full" });
  assert.equal(generated.isError, undefined, generated.text);
  const bundle = generated.structuredContent;
  assert.ok(bundle.flowDirectory.startsWith(checkout + "/"));
  assert.equal(bundle.executed, false);
  const script = await readFile(join(bundle.flowDirectory, "agent_dc.tcl"), "utf8");
  assert.match(script, /set DESIGN_TOP "arbiter"/);
  assert.match(script, /set_scan_configuration.*-chain_count 2/);
  const another = await run("eda_project_get", {}, "other", second);
  assert.notEqual(another.structuredContent.project.id, current.project.id);
  assert.equal(
    (await run("eda_project_get", { projectId: another.structuredContent.project.id })).isError,
    true,
  );
  const list = await rpc("eda.projects", { workspaceId: "main", command: { action: "list" } });
  assert.deepEqual(
    list.map(({ id }) => id),
    [current.project.id],
  );
  assert.equal((await run("eda_project_generate_flow", { directory: "../outside" })).isError, true);
  const clone = await rpc("eda.projects", {
    command: { action: "clone", projectId: current.project.id, name: "Chip alternative" },
  });
  assert.equal(clone.paseoProjectId, undefined);
  assert.equal(
    (
      await rpc("eda.projects", {
        command: { action: "sync_workspace", workspaceId: "main" },
      })
    ).project.id,
    current.project.id,
  );
});

test("registers the IDE and verification RPCs, scopes files, and retains job origin", async (t) => {
  const { root, workspace, second, rpc, api, agentTools } = await backend(t);
  const path = "rtl/top.sv";
  const content = "module top;\nendmodule\n";
  await rpc("eda.ide_write_file", { workspaceId: "main", path, content });
  assert.equal((await rpc("eda.ide_read_file", { workspaceId: "main", path })).content, content);
  assert.equal((await rpc("eda.ide_list_files", { workspaceId: "main" })).files[0].kind, "rtl");
  await symlink(second, join(workspace, "outside"), "junction");
  await assert.rejects(
    rpc("eda.ide_write_file", {
      workspaceId: "main",
      path: "outside/should-not-exist.sv",
      content,
    }),
    /outside the workspace/,
  );
  await assert.rejects(access(join(second, "should-not-exist.sv")), { code: "ENOENT" });

  const tools = await agentTools();
  const names = new Set(tools.map(({ name }) => name));
  for (const name of [
    "eda_uvm_generate",
    "eda_vcs_run",
    "eda_witness_verify",
    "eda_coverage_evaluate",
    "eda_waveform_trace",
  ]) {
    assert.ok(names.has(name), name);
  }
  const run = tools.find(({ name }) => name === "eda_run");
  const origin = { agent: { id: "agent-1", cwd: workspace, workspaceId: "main" }, paseo: api };
  const submitted = await run.execute(
    run.input.parse({
      tool: "iverilog",
      args: ["-e", 'require("fs").writeFileSync("compile.txt", "success")'],
      expectedArtifacts: ["compile.txt"],
    }),
    origin,
  );
  assert.equal(submitted.isError, undefined, submitted.text);
  const { id } = submitted.structuredContent;
  let status;
  for (let attempt = 0; attempt < 100; attempt++) {
    status = await rpc("eda.job", { jobId: id });
    if (status.status !== "running") break;
    await setTimeout(30);
  }
  assert.equal(status.status, "completed");
  assert.equal(status.progress, null);
  assert.equal(status.workspaceId, "main");
  assert.equal(status.workflowRunId, "agent-run");
  assert.equal(status.acceptance.passed, true);
  const history = tools.find(({ name }) => name === "eda_list_jobs");
  assert.ok(history);
  const recent = await history.execute(history.input.parse({ limit: 1 }), origin);
  assert.equal(recent.structuredContent.jobs[0].jobId, id);
  assert.equal(recent.structuredContent.jobs[0].status, "completed");
  const other = await history.execute(history.input.parse({}), {
    ...origin,
    agent: { ...origin.agent, id: "agent-2" },
  });
  assert.deepEqual(other.structuredContent.jobs, []);
  assert.equal(
    (await rpc("eda.jobs", { workspaceId: "main", workflowRunId: "agent-run" }))[0].id,
    id,
  );
  assert.deepEqual(await rpc("eda.jobs", { workspaceId: "main", workflowRunId: "other-run" }), []);
  assert.deepEqual(await rpc("eda.jobs", { workspaceId: "other" }), []);

  const agentCoreHome = join(root, "agent-core");
  const prior = process.env.EDA_AGENT_CORE_HOME;
  process.env.EDA_AGENT_CORE_HOME = agentCoreHome;
  t.after(() => {
    if (prior === undefined) delete process.env.EDA_AGENT_CORE_HOME;
    else process.env.EDA_AGENT_CORE_HOME = prior;
  });
  assert.equal(
    (await rpc("eda.openai_config_get", {})).configPath,
    join(agentCoreHome, "config.toml"),
  );
  const saved = await rpc("eda.openai_config_save", {
    id: "fixture",
    baseUrl: "http://127.0.0.1:9/v1",
  });
  assert.equal(saved.providers[0].wireApi, "responses");
  assert.deepEqual((await rpc("eda.openai_config_delete", { id: "fixture" })).providers, []);
});

test("reads, validates, saves and generates from the same visual and Agent flow settings", async (t) => {
  const { workspace, second, rpc, api, agentTools } = await backend(t);
  const command = async (input: Record<string, unknown>) =>
    rpc("eda.flow.configuration", { workspaceId: "main", command: input });
  const { project } = await rpc("eda.projects", {
    command: { action: "sync_workspace", workspaceId: "main" },
  });
  const projectId = project.id;
  const read = { action: "read", projectId, page: "synth-strategy" };
  const initial = await command(read);
  assert.deepEqual(
    initial.dcInputs.missing.map((item) => item.page),
    ["rtl", "inputs"],
  );
  const withList = await command({
    action: "validate",
    projectId,
    changes: {
      design: { top: "demo" },
      toolbox: { filelist: "sources.f" },
      targetLibraries: ["cell.db"],
    },
  });
  assert.deepEqual(withList.dcInputs.missing, []);
  assert.equal(withList.dcInputs.fileList, true);
  assert.ok(initial.parameters.some(({ field }) => field === "toolbox.compile_command"));
  const bad = await command({
    action: "validate",
    projectId,
    changes: { toolbox: { synthesis: { max_cores: 0, extra: true } } },
  });
  assert.equal(bad.valid, false);
  assert.ok(
    bad.issues.some(
      ({ field, page }) => field === "toolbox.synthesis.max_cores" && page === "synth-strategy",
    ),
  );
  assert.equal((await command(read)).revision, initial.revision);

  await writeFile(join(workspace, "top.v"), "module demo(input clk); endmodule\n");
  await writeFile(join(workspace, "cell.db"), "fixture library\n");
  await writeFile(join(workspace, "typ.lib"), "library(fixture) {}\n");
  await writeFile(join(workspace, "rc.tch"), "fixture RC model\n");
  await writeFile(join(workspace, "test.sdc"), "create_clock -period 8 [get_ports clk]\n");
  await writeFile(
    join(workspace, "tech.lef"),
    "VERSION 5.8 ;\nSITE unit\n  SIZE 1 BY 2 ;\nEND unit\n",
  );
  await writeFile(join(workspace, "cells.lef"), "VERSION 5.8 ;\nEND LIBRARY\n");
  await writeFile(join(workspace, "floorplan.def"), "VERSION 5.8 ;\nDESIGN demo ;\nEND DESIGN\n");
  await writeFile(join(workspace, "mmmc.tcl"), "# Reviewed fixture analysis views\n");
  const mmmc = {
    library_sets: [{ name: "typical", libs: ["typ.lib"] }],
    rc_corners: [{ name: "rc", model_file: "rc.tch" }],
    delay_corners: [{ name: "delay", library_set: "typical", rc_corner: "rc" }],
    constraint_modes: [{ name: "functional", sdc_files: ["test.sdc"] }],
    analysis_views: [{ name: "active", constraint_mode: "functional", delay_corner: "delay" }],
    setup_views: ["active"],
    hold_views: ["active"],
  };
  const tools = await agentTools();
  const config = tools.find(({ name }) => name === "eda_project_flow_config");
  const generate = tools.find(({ name }) => name === "eda_project_generate_flow");
  const context = { agent: { id: "agent", cwd: workspace, workspaceId: "main" }, paseo: api };
  const save = {
    action: "save",
    projectId,
    expectedRevision: initial.revision,
    changes: {
      design: { top: "demo", periodNs: 8 },
      targetLibraries: ["cell.db"],
      toolbox: {
        source_files: ["top.v"],
        modules: { scan: true },
        scan: { chain_count: 4 },
        synthesis: { max_cores: 3 },
        backend: {
          enabled: true,
          start_mode: "from_netlist",
          top_cell: "demo",
          netlist: "top.v",
          tech_lef: "tech.lef",
          cell_lefs: ["cells.lef"],
          mmmc_config: mmmc,
          floorplan_init: { site: "unit", core_size: [120, 90, 5, 5, 5, 5] },
        },
      },
    },
  };
  const saved = await config.execute(config.input.parse(save), context);
  assert.equal(saved.isError, undefined, saved.text);
  assert.equal(saved.structuredContent.valid, true);
  await assert.rejects(command(save), /Project changed/);
  const wrongWorkspace = await config.execute(config.input.parse(read), {
    ...context,
    agent: { ...context.agent, cwd: second },
  });
  assert.equal(wrongWorkspace.isError, true);

  const dc = await generate.execute(
    generate.input.parse({
      projectId,
      flowStage: "full",
      configuration: { toolbox: { synthesis: { max_cores: 6 } } },
    }),
    context,
  );
  assert.equal(dc.isError, undefined, dc.text);
  assert.equal(dc.structuredContent.executed, false);
  const dcScript = await readFile(join(dc.structuredContent.flowDirectory, "agent_dc.tcl"), "utf8");
  assert.match(dcScript, /set_host_options -max_cores 6/);
  assert.match(dcScript, /set_scan_configuration.*-chain_count 4/);
  const original = await command({ action: "read", projectId });
  assert.equal(original.configuration.toolbox.synthesis.max_cores, 3);
  assert.equal(original.configuration.toolbox.synthesis.path_groups, true);

  const generateBackend = (options: Record<string, unknown>) =>
    rpc("eda.generate", {
      workspaceId: "main",
      projectId,
      backendOnly: true,
      ...options,
    });
  const mmmcBundle = await generateBackend({ backendMode: "from_netlist", backendPhase: "mmmc" });
  assert.equal(mmmcBundle.runRequests.length, 0);
  assert.match(
    await readFile(join(mmmcBundle.flowDirectory, "backend/generated_mmmc.tcl"), "utf8"),
    /set_analysis_view.*active/,
  );
  const floorplan = await generateBackend({
    backendMode: "from_netlist",
    backendPhase: "floorplan",
  });
  assert.equal(floorplan.executed, false);
  assert.ok(floorplan.files.some(({ destination }) => /floorplan.*\.tcl/.test(destination)));
  const physical = await generateBackend({
    backendMode: "from_existing_floorplan",
    configuration: {
      toolbox: {
        backend: {
          floorplan_def: "floorplan.def",
          mmmc_file: "mmmc.tcl",
          cpu_count: 12,
          placement_density: 0.61,
        },
      },
    },
  });
  assert.equal(physical.executed, false);
  assert.ok(physical.files.some(({ destination }) => /cts.*\.tcl/.test(destination)));
  assert.ok(physical.files.some(({ destination }) => /route.*\.tcl/.test(destination)));
  const layout = tools.find(({ name }) => name === "eda_project_backend_layout");
  const floorplanConfig = await layout.execute(
    layout.input.parse({ action: "read", projectId }),
    context,
  );
  assert.equal(floorplanConfig.structuredContent.page.id, "floorplan");
  const reviewed = await layout.execute(
    layout.input.parse({
      action: "update",
      projectId,
      expectedRevision: saved.structuredContent.revision,
      macroPlacements: [{ instance: "u_sram", x: 20, y: 30 }],
    }),
    context,
  );
  assert.equal(reviewed.structuredContent.valid, true);
  const actualFloorplan = reviewed.structuredContent.configuration.toolbox.backend;
  assert.equal(actualFloorplan.macro_placements[0].instance, "u_sram");
  assert.equal(actualFloorplan.floorplan_init.site, "unit");
});

test("agent links identify the exact module, revision, report and line in this workspace", async (t) => {
  const { workspace, second, api, agentTools, rpc } = await backend(t, false);
  const tool = (await agentTools()).find((item) => item.name === "eda_find_reports");
  assert.ok(tool);
  const find = (input: object, cwd = workspace) =>
    tool.execute(tool.input.parse(input), {
      agent: { id: "agent", workspaceId: "main", cwd },
      paseo: api,
      signal: AbortSignal.timeout(15000),
    });
  const name = "setup [时序] (1)#2.rpt";
  for (const [moduleName, version, slack] of [
    ["uart", "v10", "0.14"],
    ["uart", "v2", "-0.2"],
    ["dma", "v2", "0.88"],
  ]) {
    const dir = join(workspace, moduleName!, version!, "reports");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, name), "Timing Report\r\n WNS " + slack + "\r\n");
    await writeFile(join(dir, "area.rpt"), "Total cell area: 1234\n");
    await writeFile(join(dir, "style.html"), "<html></html>");
  }
  await writeFile(join(second, "secret.rpt"), "WNS -1.0");
  await symlink(join(second, "secret.rpt"), join(workspace, "linked.rpt"));
  assert.equal((await find({}, second)).isError, true);
  assert.equal((await find({ query: "secret" })).structuredContent.items.length, 0);
  const search = await find({ moduleName: "uart", version: "v2", contains: "wns" });
  assert.equal(search.isError, undefined, search.text);
  const [item] = search.structuredContent.items;
  assert.equal(search.structuredContent.items.length, 1);
  assert.equal(item.line, 2);
  assert.equal(item.excerpt, "WNS -0.2");
  const link = parseReportHref(item.markdown.slice(item.markdown.indexOf("](file:") + 2, -1));
  assert.ok(link);
  assert.equal(link.workspaceId, "main");
  assert.equal(link.line, 2);
  assert.equal(link.path, join(workspace, "uart", "v2", "reports", name));
  assert.equal(parseReportHref("file:///../bad.rpt?eda-report=main&v=" + link.digest), undefined);
  await assert.rejects(rpc("eda.reports.read", { ...link, workspaceId: "other" }), /workspace/);
  const save = {
    workspaceId: "main",
    digest: link.digest,
    path: item.path,
    scope: "run",
    moduleName: "uart",
    label: "评审 1",
  };
  const saved = await rpc("eda.reports.save_version", save);
  assert.equal(saved.count, 2);
  await assert.rejects(rpc("eda.reports.save_version", save), /already has/);
  await writeFile(link.path, "Timing Report\r\n WNS -0.3\r\n");
  await assert.rejects(rpc("eda.reports.read", link), /changed/);
  await assert.rejects(rpc("eda.reports.save_version", { ...save, label: "v3" }), /changed/);
  const copy = await rpc("eda.reports.read", { ...link, path: saved.path + "/" + item.path });
  assert.match(copy.text, /WNS -0\.2/);
  const found = await find({ moduleName: "uart", latestOnly: true, contains: "WNS" });
  assert.equal(found.structuredContent.items.length, 1);
  assert.equal(found.structuredContent.items[0].version.label, "v10");
  const first = await find({ query: "setup", limit: 1 });
  assert.equal(first.structuredContent.nextOffset, 1);
  const next = await find({ query: "setup", offset: 1, limit: 1 });
  assert.notEqual(first.structuredContent.items[0].path, next.structuredContent.items[0].path);
  assert.equal(versionName.safeParse("../outside").success, false);
  await symlink(second, join(workspace, "eda-report-versions", "alias"), "junction");
  await assert.rejects(
    rpc("eda.reports.save_version", {
      ...save,
      digest: (await rpc("eda.reports.read", { workspaceId: "main", path: item.path })).digest,
      moduleName: "alias",
      scope: "file",
    }),
    /directory/,
  );
});
test("separate runs of one DC revision and VCS test retain their own identities", async (t) => {
  const { workspace, rpc } = await backend(t, false);
  for (const [run, day] of [
    ["first", "01"],
    ["second", "02"],
  ]) {
    const dir = join(workspace, "eda-jobs", run!);
    const vcs = join(workspace, "eda-vcs-runs", run!);
    const time = "2026-05-" + day + "T03:00:00Z";
    await mkdir(join(dir, "flow", "reports"), { recursive: true });
    await mkdir(vcs, { recursive: true });
    await writeFile(join(dir, "job.json"), JSON.stringify({ createdAt: time, tool: "dc" }));
    await writeFile(join(dir, "flow", "project.json"), JSON.stringify({ design: { top: "alu" } }));
    await writeFile(
      join(dir, "inputs.json"),
      JSON.stringify({ projectRevision: 8, generationId: "gen-" + run }),
    );
    await writeFile(join(dir, "flow", "reports", "area.rpt"), "Total cell area: 3");
    await writeFile(join(vcs, "report.json"), JSON.stringify({ startedAt: time, tbTop: "alu_tb" }));
    await writeFile(join(vcs, "simulation.rpt"), "UVM_ERROR : 0");
  }
  const files: ReportFile[] = (await rpc("eda.reports.list", { workspaceId: "main" })).reports;
  const jobs = files.filter((f) => f.version?.source === "job");
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0]!.version?.generationId, "gen-second");
  assert.equal(jobs[0]!.version?.projectRevision, "8");
  assert.equal(jobs[1]!.version?.current, false);
  assert.deepEqual(
    files
      .filter((f) => f.version?.current)
      .map((f) => [f.version?.moduleName, f.version?.runId])
      .sort(),
    [
      ["alu", "second"],
      ["alu_tb", "second"],
    ],
  );
});

test("the report catalog and agent retain all modules and versions beyond 1000 reports", async (t) => {
  const { workspace, rpc, api, agentTools } = await backend(t, false);
  for (let m = 0; m < 12; m++) {
    for (let v = 10; v > 0; v--) {
      const folder = join(workspace, "unit_" + m, "v" + v, "reports");
      await mkdir(folder, { recursive: true });
      await Promise.all(
        Array.from({ length: 9 }, (_, i) =>
          writeFile(
            join(folder, "timing_" + i + ".rpt"),
            "Timing Report\nWNS " + v + "." + i + "\n",
          ),
        ),
      );
    }
  }
  const catalog = await rpc("eda.reports.list", { workspaceId: "main" });
  const reports: ReportFile[] = catalog.reports;
  assert.equal(catalog.limited, false);
  assert.equal(reports.length, 1080);
  const latest = reports.filter((f) => f.version?.current);
  assert.equal(latest.length, 108);
  assert.ok(latest.every((f) => f.version?.label === "v10"));
  const tool = (await agentTools()).find((item) => item.name === "eda_find_reports");
  assert.ok(tool);
  const result = await tool.execute(
    tool.input.parse({ moduleName: "unit_11", version: "v1", contains: "WNS 1.8" }),
    {
      agent: { id: "agent", workspaceId: "main", cwd: workspace },
      paseo: api,
      signal: AbortSignal.timeout(15000),
    },
  );
  assert.equal(result.isError, undefined, result.text);
  const found = result.structuredContent.items;
  assert.equal(found.length, 1);
  assert.equal(found[0].path, "unit_11/v1/reports/timing_8.rpt");
  assert.equal(found[0].line, 2);
});
