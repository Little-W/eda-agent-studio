import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const reportKinds = [
  "timing",
  "synthesis",
  "dft",
  "physical",
  "simulation",
  "summary",
  "other",
] as const;
export const reportVersion = z.object({
  moduleName: z.string(),
  id: z.string(),
  label: z.string(),
  createdAt: z.number(),
  source: z.enum(["job", "vcs", "folder", "saved", "loose"]),
  runId: z.string().optional(),
  generationId: z.string().optional(),
  projectRevision: z.string().optional(),
  current: z.boolean(),
});
export type ReportVersion = z.infer<typeof reportVersion>;
const libraryFile = z.object({
  path: z.string(),
  name: z.string(),
  kind: z.enum(reportKinds),
  size: z.number().nonnegative(),
  modifiedAt: z.number(),
});
export const reportFile = libraryFile.extend({ version: reportVersion.optional() });
export type ReportFile = z.infer<typeof reportFile>;

export const documentFile = libraryFile.extend({ kind: z.enum(["markdown", "text"]) });
export type DocumentFile = z.infer<typeof documentFile>;
export type LibraryFile = ReportFile | DocumentFile;
const workspace = z.object({ workspaceId: z.string().min(1) });
export const edaReportList = defineRpc({
  name: "eda.reports.list",
  input: workspace,
  output: z.object({ reports: z.array(reportFile), limited: z.boolean() }),
});
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const edaReportRead = defineRpc({
  name: "eda.reports.read",
  input: workspace.extend({ path: z.string().min(1).max(4096), digest: digest.optional() }),
  output: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("ready"),
      file: reportFile,
      digest,
      absolutePath: z.string(),
      text: z.string(),
    }),
    z.object({
      status: z.enum(["too-large", "not-text"]),
      file: reportFile,
      digest,
      absolutePath: z.string(),
    }),
  ]),
});
export const versionName = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[\p{L}\p{N}_$][\p{L}\p{N}._ $-]*$/u)
  .refine((v) => !v.endsWith("."));
export const edaReportSaveVersion = defineRpc({
  name: "eda.reports.save_version",
  input: workspace.extend({
    path: z.string().min(1).max(4096),
    digest,
    moduleName: versionName,
    label: versionName,
    scope: z.enum(["file", "run"]),
  }),
  output: z.object({ path: z.string(), count: z.number().int() }),
});
export const reportSearch = z
  .object({
    query: z
      .string()
      .trim()
      .max(240)
      .optional()
      .describe("Words in report name, path, module, version or run ID"),
    moduleName: z.string().min(1).max(200).optional(),
    version: z
      .string()
      .min(1)
      .max(1024)
      .optional()
      .describe("Exact version label, version ID, run ID, generation ID or project revision"),
    latestOnly: z
      .boolean()
      .optional()
      .describe("Newest matching version per module. Omit to include history."),
    kind: z.enum(reportKinds).optional(),
    contains: z
      .string()
      .min(1)
      .max(240)
      .optional()
      .describe("Literal text inside a report, e.g. WNS. Links open at the first matching line."),
    limit: z.number().int().min(1).max(30).optional(),
    offset: z.number().int().min(0).max(60000).optional(),
  })
  .strict();
export const edaDocumentList = defineRpc({
  name: "eda.documents.list",
  input: workspace,
  output: z.object({ documents: z.array(documentFile), limited: z.boolean() }),
});
export const edaDocumentRead = defineRpc({
  name: "eda.documents.read",
  input: workspace.extend({ path: z.string().min(1).max(4096) }),
  output: z.discriminatedUnion("status", [
    z.object({
      status: z.literal("ready"),
      file: documentFile,
      absolutePath: z.string(),
      text: z.string(),
    }),
    z.object({
      status: z.enum(["too-large", "not-text"]),
      file: documentFile,
      absolutePath: z.string(),
    }),
  ]),
});
export const edaReportEditor = defineRpc({
  name: "eda.reports.editor",
  input: z.object({}),
  output: z.object({ html: z.string() }),
});

export const reportPanelTarget = z.object({
  path: z.string().min(1).max(4096),
  digest,
  line: z.number().int().positive().optional(),
});

export const reportFilters = z.object({
  search: z.string(),
  category: z.string(),
  moduleName: z.string(),
  version: z.string(),
  latest: z.boolean(),
  folders: z.boolean(),
});
export type ReportFilters = z.output<typeof reportFilters>;
