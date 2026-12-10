//! Standalone executor entry point; startup and sandbox dispatch are shared with Codex.

#[cfg(all(
    target_os = "linux",
    target_env = "musl",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
#[global_allocator]
static ALLOCATOR: tikv_jemallocator::Jemalloc = tikv_jemallocator::Jemalloc;

fn main() -> anyhow::Result<()> {
    agent_core_build_info::initialize!();
    agent_core_exec_server_cli::run_standalone()
}
