#[cfg(target_os = "windows")]
fn main() -> anyhow::Result<()> {
    agent_core_windows_sandbox::setup_helper_main()
}

#[cfg(not(target_os = "windows"))]
fn main() {
    panic!("agent-core-windows-sandbox-setup is Windows-only");
}
