import type { Graph } from "../shared/workflows.js";

export interface FlowDocument extends Graph {
  id: string;
  name: string;
  description: string;
  revision: number;
  sessionId?: string;
  createdAt?: string;
  updatedAt?: string;
  status?: string;
  port?: number;
  apiKey?: string;
  apiKeyHash?: string;
  endpoint?: string;
  model?: string;
}
type TemplateKind = "role" | "task" | "database" | "group";
interface Options {
  expectedRevision?: number;
}
type JsonObject = Record<string, unknown>;

export class FlowStore {
  constructor(root: string);
  init(): Promise<void>;
  listWorkflows(sessionId?: string): Promise<FlowDocument[]>;
  getWorkflow(sessionId: string, id: string): Promise<FlowDocument | null>;
  saveWorkflow(value: FlowDocument, sessionId: string, options?: Options): Promise<FlowDocument>;
  deleteWorkflow(sessionId: string, id: string): Promise<boolean>;
  listServices(sessionId?: string): Promise<FlowDocument[]>;
  getService(sessionId: string, id: string): Promise<FlowDocument | null>;
  getServiceById(id: string): Promise<FlowDocument | null>;
  saveService(value: FlowDocument, sessionId: string, options?: Options): Promise<FlowDocument>;
  deleteService(sessionId: string, id: string): Promise<boolean>;
  getFlowTemplate(id: string): Promise<FlowDocument | null>;
  listFlowTemplates(): Promise<FlowDocument[]>;
  saveFlowTemplate(value: FlowDocument, options?: Options): Promise<FlowDocument>;
  deleteFlowTemplate(id: string): Promise<boolean>;
  listRuns(flowId: string, sessionId?: string): Promise<JsonObject[]>;
  getRun(id: string): Promise<JsonObject | null>;
  listToolCombos(): Promise<JsonObject[]>;
  saveToolCombo(combo: JsonObject): Promise<JsonObject>;
  deleteToolCombo(id: string): Promise<boolean>;
  listTemplates(kind: TemplateKind): Promise<JsonObject[]>;
  getTemplate(kind: TemplateKind, id: string): Promise<JsonObject | null>;
  saveTemplate(kind: TemplateKind, row: JsonObject): Promise<JsonObject>;
  userIdMap(serviceId: string): Promise<Record<string, string>>;
  mergeUserIdMap(
    serviceId: string,
    entries: Record<string, string>,
  ): Promise<Record<string, string>>;
}
export class AssetStore {
  constructor(root: string);
  init(): Promise<void>;
  seedParentDuties(): Promise<void>;
  close(): void;
}
export class SchedulerTaskStore {
  constructor(root: string);
  list(): Promise<JsonObject[]>;
  readRuntime(taskId: string): Promise<JsonObject>;
  writeRuntime(taskId: string, runtime: JsonObject): Promise<void>;
}
export class SchedulerEngine {
  constructor(deps: Record<string, unknown>);
  readonly sweeping: Promise<void> | null;
  start(): () => void;
  dispose(): void;
  sweep(): Promise<void>;
}
type Group = new (
  ctx: unknown,
  host: unknown,
) => { handle(key: string, args: unknown): Promise<unknown> };
export const TemplateEndpoints: Group;
export const AssetEndpoints: Group;
export const ExperienceEndpoints: Group;
export const SchedulerEndpoints: Group;
export class ExperienceService {
  constructor(deps: unknown);
  list(input: unknown): Promise<unknown>;
}
export function exportWorkflowBundle(
  store: FlowStore,
  sessionId: string,
  id: string,
): Promise<string>;
export function exportAgentTemplate(store: FlowStore, id: string): Promise<string>;
export function importWorkflowBundle(
  store: FlowStore,
  json: unknown,
  options?: { conflictMode?: unknown },
): Promise<unknown>;
export function importAgentTemplate(
  store: FlowStore,
  json: unknown,
  options?: { conflictMode?: unknown },
): Promise<unknown>;
export function validateConditionScriptPath(value: string): Promise<unknown>;
export function createConditionScriptRunner(options?: { env?: NodeJS.ProcessEnv }): {
  run(input: unknown): Promise<unknown>;
};
