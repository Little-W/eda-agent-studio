use anyhow::Context;
use anyhow::Result;
use agent_core_app_server::in_process::EmbeddedNetworkPolicy;
use agent_core_cloud_config::managed_config_bundle_loader_for_storage;
use agent_core_config::CloudConfigBundleLoader;
use agent_core_config::ConfigLoadOptions;
use agent_core_core::config::Config;
use agent_core_core::config::ConfigBuilder;
use agent_core_core::config::ConfigOverrides;
use agent_core_core::config::LoaderOverrides;
use agent_core_core::config::bootstrap_auth_config;
use agent_core_core::config::find_agent_core_home;
use agent_core_core::config::load_config_toml_with_layer_stack;
use agent_core_utils_absolute_path::AbsolutePathBuf;
use agent_core_utils_cli::CliConfigOverrides;

pub async fn load_config(
    config_overrides: &CliConfigOverrides,
    loader_overrides: LoaderOverrides,
) -> Result<Config> {
    load_config_with_resolution(config_overrides, loader_overrides, /*resolution*/ None).await
}

pub(crate) async fn load_config_with_resolution(
    config_overrides: &CliConfigOverrides,
    loader_overrides: LoaderOverrides,
    resolution: Option<&agent_core_config::ConfigServerResolution>,
) -> Result<Config> {
    let mut config = config_builder(
        config_overrides,
        loader_overrides,
        ConfigOverrides::default(),
        resolution,
    )
    .await?
    .build()
    .await
    .context("failed to load configuration")?;
    config.config_layer_stack.ensure_config_server_applied()?;
    EmbeddedNetworkPolicy::default().activate(&mut config);
    Ok(config)
}

pub async fn config_builder(
    config_overrides: &CliConfigOverrides,
    loader_overrides: LoaderOverrides,
    harness_overrides: ConfigOverrides,
    resolution: Option<&agent_core_config::ConfigServerResolution>,
) -> Result<ConfigBuilder> {
    let network_policy = EmbeddedNetworkPolicy::load(&loader_overrides).await;
    let cli_overrides = config_overrides
        .parse_overrides()
        .map_err(anyhow::Error::msg)?;
    let agent_core_home = find_agent_core_home().context("failed to resolve CODEX_HOME")?;
    let cwd = match harness_overrides.cwd.as_deref() {
        Some(cwd) => AbsolutePathBuf::relative_to_current_dir(cwd),
        None => AbsolutePathBuf::current_dir(),
    }
    .context("failed to resolve current directory")?;
    let bootstrap_config = load_config_toml_with_layer_stack(
        agent_core_home.as_path(),
        Some(&cwd),
        cli_overrides.clone(),
        ConfigLoadOptions {
            loader_overrides: loader_overrides.clone(),
            strict_config: false,
            cloud_config_bundle: CloudConfigBundleLoader::default(),
        },
    )
    .await
    .context("failed to load bootstrap configuration")?;
    let cloud_config_bundle = managed_config_bundle_loader_for_storage(
        network_policy.bind_bootstrap_auth(
            bootstrap_auth_config(agent_core_home.as_path(), &bootstrap_config)
                .context("failed to resolve cloud configuration authentication")?,
        ),
        bootstrap_config.config_layer_stack.requirements_toml(),
        /*enable_codex_api_key_env*/ false,
        resolution,
    )
    .await
    .context("failed to initialize cloud configuration authentication")?;

    Ok(ConfigBuilder::default()
        .agent_core_home(agent_core_home.to_path_buf())
        .cli_overrides(cli_overrides)
        .loader_overrides(loader_overrides)
        .harness_overrides(harness_overrides)
        .cloud_config_bundle(cloud_config_bundle)
        .fallback_cwd(Some(cwd.to_path_buf())))
}
