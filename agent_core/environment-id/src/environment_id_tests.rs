#![cfg(test)]

use super::*;
use anyhow::Result;
use agent_core_protocol::SessionId;
use agent_core_state::SessionModelIdMapping;
use agent_core_state::SqliteConfig;
use agent_core_state::StateRuntime;
use agent_core_utils_absolute_path::test_support::PathExt;
use pretty_assertions::assert_eq;

#[tokio::test]
async fn session_resolves_the_same_environment_pair_after_restart() -> Result<()> {
    let home = tempfile::tempdir()?;
    let config = SqliteConfig::new_for_testing(home.path().abs());
    let session = SessionId::new();
    let registered = RegisteredEnvironmentId::new("remote");
    let store = StateRuntime::init(config.clone(), "test".into()).await?;
    let ids = SessionModelIdMapping::new(session, Ok(store));
    let id: EnvironmentIdPair = ids.get_or_assign(registered.clone()).await?;
    assert_eq!(id.registered(), &registered);
    drop(ids);

    let reopened = StateRuntime::init(config, "test".into()).await?;
    let ids = SessionModelIdMapping::new(session, Ok(reopened));
    assert_eq!(
        ids.get_or_assign::<EnvironmentIdPair>(registered).await?,
        id
    );
    Ok(())
}
