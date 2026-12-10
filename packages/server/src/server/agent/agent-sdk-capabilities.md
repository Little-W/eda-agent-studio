# Agent Core Runtime Notes

Agent Core runs as the `agent_core` app-server process. The Paseo server communicates with it over
JSON-RPC messages carried as newline-delimited JSON.

- New and resumed sessions use the app-server thread and turn methods. Thread identifiers and
  history remain owned by Agent Core, while Paseo stores the agent state needed by its workspace
  and timeline features.
- Notifications provide message, reasoning, tool, command, file-change, plan, and usage updates.
  The server translates these notifications into Paseo stream events and permission requests.
- Provider runtime settings supply the launch command and environment. Custom OpenAI-compatible
  model sources are written into an isolated Agent Core configuration for the session.
- The data directory is selected with `EDA_AGENT_CORE_HOME`, defaulting to
  `~/.eda-agent-studio/agent_core`.
- The provider installation details show the detected version and link to EDA Agent Studio releases.
