import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(repoRoot, relPath), "utf8");
}

test("Agent Goal plugin is embedded in plugins/ and registered in builtinPlugins", () => {
  const builtinSrc = readRepoFile("packages/server/src/server/plugins/builtin/index.ts");
  assert.match(builtinSrc, /"codex-goal"/, "builtinPlugins must include codex-goal");

  const manifest = JSON.parse(readRepoFile("plugins/codex-goal/paseo-plugin.json"));
  assert.equal(manifest.id, "codex-goal");
  assert.equal(manifest.name, "Agent Goal");
  assert.equal(manifest.translations?.["zh-CN"]?.name, "Agent Goal");

  const tsconfig = readRepoFile("plugins/tsconfig.json");
  assert.match(tsconfig, /codex-goal\/\*\*\/\*\.ts/);
  assert.match(tsconfig, /codex-goal\/\*\*\/\*\.tsx/);
});

test("Agent Goal plugin isolates storage under EDA_AGENT_CORE_HOME and removes @iarna/toml", () => {
  const storeSrc = readRepoFile("plugins/codex-goal/server/store.ts");
  assert.doesNotMatch(storeSrc, /@iarna\/toml/, "store.ts should not depend on @iarna/toml");
  assert.match(storeSrc, /EDA_AGENT_CORE_HOME/);
  assert.doesNotMatch(storeSrc, /CODEX_HOME/);
  assert.match(storeSrc, /\.eda-agent-studio",\s*"agent_core"/);
  assert.match(storeSrc, /export function parseSqliteHomeFromToml/);

  const handoffSrc = readRepoFile("plugins/codex-goal/server/agent-core-handoff.ts");
  assert.match(handoffSrc, /EDA_AGENT_CORE_BIN/);
  assert.match(handoffSrc, /"agent_core"/);
  assert.match(handoffSrc, /eda_agent_goal/);

  const clientSrc = readRepoFile("plugins/codex-goal/index.client.tsx");
  assert.match(clientSrc, /addComposerPill/);
  assert.match(clientSrc, /title:\s*"Agent Goal"/);

  const sharedGoal = readRepoFile("plugins/codex-goal/shared/goal.ts");
  assert.match(sharedGoal, /\["agent_core",\s*"Agent Core"\]/);
});

test("Agent Goal server injects goal_manager alongside todo_write and todo_read", () => {
  const serverSrc = readRepoFile("plugins/codex-goal/index.server.ts");
  assert.match(serverSrc, /const goalToolName = "goal_manager"/);
  assert.match(serverSrc, /name:\s*"todo_write"/);
  assert.match(serverSrc, /name:\s*"todo_read"/);
  assert.match(
    serverSrc,
    /status:\s*z\.enum\(\["pending",\s*"in_progress",\s*"completed",\s*"cancelled"\]\)/,
  );
  assert.match(serverSrc, /priority:\s*z\.enum\(\["high",\s*"medium",\s*"low"\]\)/);
  assert.match(
    serverSrc,
    /tools:\s*\[\.\.\.request\.tools,\s*contribution\.tool,\s*todoWriteTool,\s*todoReadTool\]/,
  );
});

test("agent_core implements native todo_write/todo_read tools and autonomous goal creation", () => {
  const todoSpec = readRepoFile("agent_core/core/src/tools/handlers/todo_spec.rs");
  assert.match(todoSpec, /pub const TODO_WRITE_TOOL_NAME: &str = "todo_write"/);
  assert.match(todoSpec, /pub const TODO_READ_TOOL_NAME: &str = "todo_read"/);

  const todoHandler = readRepoFile("agent_core/core/src/tools/handlers/todo.rs");
  assert.match(todoHandler, /pub struct TodoWriteHandler/);
  assert.match(todoHandler, /pub struct TodoReadHandler/);
  assert.match(todoHandler, /EventMsg::PlanUpdate\(UpdatePlanArgs/);
  assert.match(todoHandler, /session\.set_todo_items/);
  assert.match(todoHandler, /session\.todo_items\(\)\.await/);

  const handlersMod = readRepoFile("agent_core/core/src/tools/handlers/mod.rs");
  assert.match(handlersMod, /pub use todo::TodoWriteHandler;/);
  assert.match(handlersMod, /pub use todo::TodoReadHandler;/);

  const specPlan = readRepoFile("agent_core/core/src/tools/spec_plan.rs");
  assert.match(specPlan, /registry\.add\(TodoWriteHandler\)/);
  assert.match(specPlan, /registry\.add\(TodoReadHandler\)/);

  const sessionState = readRepoFile("agent_core/core/src/state/session.rs");
  assert.match(sessionState, /todo_items:\s*Vec<crate::tools::handlers::todo::TodoItem>/);

  const goalSpec = readRepoFile("agent_core/ext/goal/src/spec.rs");
  assert.match(goalSpec, /proactively create a goal for complex multi-step/);
});

test("server provider maps todo_write tool calls to frontend todo timeline items and enables goals for agent_core", () => {
  const providerSrc = readRepoFile(
    "packages/server/src/server/agent/providers/agent-core-app-server-agent.ts",
  );
  assert.match(providerSrc, /export function mapTodoWriteToTodo/);
  assert.match(providerSrc, /extractTodoWriteItemsFromMcpToolCall/);
  assert.match(providerSrc, /EDA_AGENT_CORE_ENABLE_GOALS/);
  assert.match(providerSrc, /launchBinary\.includes\("agent_core"\)/);
});
