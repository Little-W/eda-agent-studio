// Release builds exceed rustc's default query depth when laying out the async
// MessageProcessor::handle_initialized_client_request future.
#![recursion_limit = "256"]

//! Entry-point for the `agent-core-exec` binary.
//!
//! When this CLI is invoked normally, it parses the standard `agent-core-exec` CLI
//! options and launches the non-interactive Codex agent. However, if it is
//! invoked with arg0 as `agent-core-linux-sandbox`, we instead treat the invocation
//! as a request to run the logic for the standalone `agent-core-linux-sandbox`
//! executable. The helper applies the requested Linux sandbox policy before
//! starting the command.
//!
//! This allows us to ship a completely separate set of functionality as part
//! of the `agent-core-exec` binary.
use clap::CommandFactory;
use clap::Parser;
use agent_core_arg0::Arg0DispatchPaths;
use agent_core_arg0::arg0_dispatch_or_else;
use agent_core_exec::Cli;
use agent_core_exec::run_main;
use agent_core_utils_cli::CliConfigOverrides;
use agent_core_utils_cli::collect_config_overrides;
use std::ffi::OsString;

#[derive(Parser, Debug)]
struct TopCli {
    #[clap(flatten)]
    config_overrides: CliConfigOverrides,

    #[clap(flatten)]
    inner: Cli,
}

fn parse_cli(args: impl IntoIterator<Item = impl Into<OsString>>) -> anyhow::Result<Cli> {
    let args: Vec<OsString> = args.into_iter().map(Into::into).collect();
    let mut top_cli = TopCli::parse_from(&args);
    if top_cli.inner.command.is_some() && !top_cli.config_overrides.raw_overrides.is_empty() {
        top_cli.config_overrides = collect_config_overrides(TopCli::command(), args)?;
    }
    let mut inner = top_cli.inner;
    inner.shared.override_usage =
        agent_core_utils_cli::OverrideUsage::capture(&top_cli.config_overrides)
            .map_err(anyhow::Error::msg)?;
    inner
        .config_overrides
        .prepend_root_overrides(top_cli.config_overrides);
    Ok(inner)
}

fn main() -> anyhow::Result<()> {
    arg0_dispatch_or_else(|arg0_paths: Arg0DispatchPaths| async move {
        let inner = parse_cli(std::env::args_os())?;
        run_main(inner, arg0_paths).await?;
        Ok(())
    })
}

#[cfg(test)]
#[path = "main_tests.rs"]
mod tests;
