import type { ProviderOptions, ToolPolicy } from "@getpaseo/protocol/agent-types";
import { z } from "zod";

const ApprovalPolicySchema = z.union([
  z.enum(["untrusted", "on-request", "never"]),
  z
    .object({
      granular: z
        .object({
          sandbox_approval: z.boolean().optional(),
          rules: z.boolean().optional(),
          mcp_elicitations: z.boolean().optional(),
          request_permissions: z.boolean().optional(),
          skill_approval: z.boolean().optional(),
        })
        .strict(),
    })
    .strict(),
]);

const NetworkPolicySchema = z
  .object({
    enabled: z.boolean().optional(),
    proxy_url: z.string().optional(),
    socks_url: z.string().optional(),
    enable_socks5: z.boolean().optional(),
    enable_socks5_udp: z.boolean().optional(),
    allow_local_binding: z.boolean().optional(),
    allow_upstream_proxy: z.boolean().optional(),
    dangerously_allow_all_unix_sockets: z.boolean().optional(),
    dangerously_allow_non_loopback_proxy: z.boolean().optional(),
    domains: z.record(z.string(), z.enum(["allow", "deny"])).optional(),
    unix_sockets: z.record(z.string(), z.enum(["allow", "deny"])).optional(),
  })
  .strict();

// Agent Core config reference, maintained against Agent Core CLI 0.143+.
export const AgentCoreProviderOptionsSchema = z
  .object({
    // Composer controls, not Agent Core config: the provider reads them and keeps them out of `config`.
    service_tier: z.string().optional(),
    plan_mode: z.boolean().optional(),
    approval_policy: ApprovalPolicySchema.optional(),
    sandbox_mode: z.enum(["read-only", "workspace-write", "danger-full-access"]).optional(),
    sandbox_workspace_write: z
      .object({
        writable_roots: z.array(z.string()).optional(),
        network_access: z.boolean().optional(),
        exclude_slash_tmp: z.boolean().optional(),
        exclude_tmpdir_env_var: z.boolean().optional(),
      })
      .strict()
      .optional(),
    web_search: z.enum(["disabled", "cached", "indexed", "live"]).optional(),
    features: z
      .object({
        network_proxy: z.union([z.boolean(), NetworkPolicySchema]).optional(),
        multi_agent_v2: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict() satisfies z.ZodType<ProviderOptions>;

export type AgentCoreProviderOptions = z.infer<typeof AgentCoreProviderOptionsSchema>;

const MCP_SERVERS_PREFIX = "mcp_servers.";

function buildAgentCoreToolApprovals(
  tools: string[],
): Record<string, { approval_mode: "approve" }> {
  return Object.fromEntries(tools.map((tool) => [tool, { approval_mode: "approve" }]));
}

function withAgentCoreToolApprovals(
  serverConfig: Record<string, unknown>,
  tools: string[],
): Record<string, unknown> {
  return {
    ...serverConfig,
    enabled_tools: tools,
    default_tools_approval_mode: "prompt",
    tools: buildAgentCoreToolApprovals(tools),
  };
}

export function applyAgentCoreToolPolicy(
  config: Record<string, unknown>,
  toolPolicy: ToolPolicy | undefined,
): Record<string, unknown> {
  if (!toolPolicy || toolPolicy.preapproved.length === 0) return config;

  const grantsByServer = new Map<string, string[]>();
  for (const grant of toolPolicy.preapproved) {
    const tools = grantsByServer.get(grant.server) ?? [];
    tools.push(grant.tool);
    grantsByServer.set(grant.server, tools);
  }

  // Agent Core's `apply_toml_override` splits dotted paths on `.`, so a server name
  // containing `.` cannot be addressed as `mcp_servers.<name>`. Keep all MCP
  // entries in one `mcp_servers` table in that case so Agent Core's unordered config
  // map cannot apply a whole-table override after a dotted one.
  const hasWholeTable = "mcp_servers" in config;
  const hasDottedGrantName = [...grantsByServer.keys()].some((server) => server.includes("."));
  if (hasWholeTable || hasDottedGrantName) {
    const next: Record<string, unknown> = {};
    const mcpServers = readRecord(config.mcp_servers);
    for (const [key, value] of Object.entries(config)) {
      if (key === "mcp_servers") continue;
      if (key.startsWith(MCP_SERVERS_PREFIX)) {
        mcpServers[key.slice(MCP_SERVERS_PREFIX.length)] = value;
      } else {
        next[key] = value;
      }
    }
    for (const [server, tools] of grantsByServer) {
      mcpServers[server] = withAgentCoreToolApprovals(readRecord(mcpServers[server]), tools);
    }
    next.mcp_servers = mcpServers;
    return next;
  }

  const next: Record<string, unknown> = { ...config };
  for (const [server, tools] of grantsByServer) {
    const key = `${MCP_SERVERS_PREFIX}${server}`;
    if (key in next) {
      next[key] = withAgentCoreToolApprovals(readRecord(next[key]), tools);
    } else {
      next[`${key}.enabled_tools`] = tools;
      next[`${key}.default_tools_approval_mode`] = "prompt";
      next[`${key}.tools`] = buildAgentCoreToolApprovals(tools);
    }
  }
  return next;
}

/**
 * Auto-approves a single tool on an already-configured Agent Core MCP server without
 * narrowing `enabled_tools` or changing `default_tools_approval_mode`, so other
 * tools on the same server keep their existing visibility and approval policy.
 */
export function applyAgentCoreMcpToolApproval(
  config: Record<string, unknown>,
  server: string,
  tool: string,
): Record<string, unknown> {
  const approveServerTool = (serverConfig: Record<string, unknown>): Record<string, unknown> => {
    const existingTools = readRecord(serverConfig.tools);
    let enabledTools: unknown[] | undefined;
    if (Array.isArray(serverConfig.enabled_tools)) {
      enabledTools = serverConfig.enabled_tools.includes(tool)
        ? serverConfig.enabled_tools
        : [...serverConfig.enabled_tools, tool];
    }
    return {
      ...serverConfig,
      ...(enabledTools ? { enabled_tools: enabledTools } : {}),
      tools: {
        ...existingTools,
        [tool]: { approval_mode: "approve" },
      },
    };
  };

  if ("mcp_servers" in config) {
    const mcpServers = readRecord(config.mcp_servers);
    if (!(server in mcpServers)) return config;
    mcpServers[server] = approveServerTool(readRecord(mcpServers[server]));
    return { ...config, mcp_servers: mcpServers };
  }

  const key = `${MCP_SERVERS_PREFIX}${server}`;
  if (!(key in config)) return config;
  return {
    ...config,
    [key]: approveServerTool(readRecord(config[key])),
  };
}

function readRecord(value: unknown): Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
}
