use agent_core_utils_absolute_path::AbsolutePathBuf;
use dirs::home_dir;
use std::path::PathBuf;

/// Returns the Agent Core data directory, configured by `EDA_AGENT_CORE_HOME`.
/// If the variable is unset, this defaults to `~/.eda-agent-studio/agent_core`.
///
/// - If `EDA_AGENT_CORE_HOME` is set, the value must exist and be a directory. The
///   value will be canonicalized and this function will Err otherwise.
/// - If `EDA_AGENT_CORE_HOME` is not set, this function does not verify that the
///   directory exists.
pub fn find_agent_core_home() -> std::io::Result<AbsolutePathBuf> {
    let agent_core_home_env = std::env::var("EDA_AGENT_CORE_HOME")
        .ok()
        .filter(|val| !val.is_empty());
    find_agent_core_home_from_env(agent_core_home_env.as_deref())
}

fn find_agent_core_home_from_env(agent_core_home_env: Option<&str>) -> std::io::Result<AbsolutePathBuf> {
    // Honor the `EDA_AGENT_CORE_HOME` environment variable when it is set to allow users
    // (and tests) to override the default location.
    match agent_core_home_env {
        Some(val) => {
            let path = PathBuf::from(val);
            let metadata = std::fs::metadata(&path).map_err(|err| match err.kind() {
                std::io::ErrorKind::NotFound => std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    format!("EDA_AGENT_CORE_HOME points to {val:?}, but that path does not exist"),
                ),
                _ => std::io::Error::new(
                    err.kind(),
                    format!("failed to read EDA_AGENT_CORE_HOME {val:?}: {err}"),
                ),
            })?;

            if !metadata.is_dir() {
                Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    format!("EDA_AGENT_CORE_HOME points to {val:?}, but that path is not a directory"),
                ))
            } else {
                let canonical = path.canonicalize().map_err(|err| {
                    std::io::Error::new(
                        err.kind(),
                        format!("failed to canonicalize EDA_AGENT_CORE_HOME {val:?}: {err}"),
                    )
                })?;
                AbsolutePathBuf::from_absolute_path(canonical)
            }
        }
        None => {
            let mut p = home_dir().ok_or_else(|| {
                std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "Could not find home directory",
                )
            })?;
            p.push(".eda-agent-studio");
            p.push("agent_core");
            AbsolutePathBuf::from_absolute_path(p)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::find_agent_core_home_from_env;
    use agent_core_utils_absolute_path::AbsolutePathBuf;
    use dirs::home_dir;
    use pretty_assertions::assert_eq;
    use std::fs;
    use std::io::ErrorKind;
    use tempfile::TempDir;

    #[test]
    fn agent_core_home_env_missing_path_is_fatal() {
        let temp_home = TempDir::new().expect("temp home");
        let missing = temp_home.path().join("missing-agent-core-home");
        let missing_str = missing
            .to_str()
            .expect("missing Agent Core home path should be valid UTF-8");

        let err = find_agent_core_home_from_env(Some(missing_str))
            .expect_err("missing EDA_AGENT_CORE_HOME");
        assert_eq!(err.kind(), ErrorKind::NotFound);
        assert!(
            err.to_string().contains("EDA_AGENT_CORE_HOME"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn agent_core_home_env_file_path_is_fatal() {
        let temp_home = TempDir::new().expect("temp home");
        let file_path = temp_home.path().join("agent-core-home.txt");
        fs::write(&file_path, "not a directory").expect("write temp file");
        let file_str = file_path
            .to_str()
            .expect("file Agent Core home path should be valid UTF-8");

        let err = find_agent_core_home_from_env(Some(file_str)).expect_err("file Agent Core home");
        assert_eq!(err.kind(), ErrorKind::InvalidInput);
        assert!(
            err.to_string().contains("not a directory"),
            "unexpected error: {err}"
        );
    }

    #[test]
    fn agent_core_home_env_valid_directory_canonicalizes() {
        let temp_home = TempDir::new().expect("temp home");
        let temp_str = temp_home
            .path()
            .to_str()
            .expect("temporary Agent Core home path should be valid UTF-8");

        let resolved =
            find_agent_core_home_from_env(Some(temp_str)).expect("valid Agent Core home");
        let expected = temp_home
            .path()
            .canonicalize()
            .expect("canonicalize temp home");
        let expected = AbsolutePathBuf::from_absolute_path(expected).expect("absolute home");
        assert_eq!(resolved, expected);
    }

    #[test]
    fn agent_core_home_without_env_uses_default_home_dir() {
        let resolved = find_agent_core_home_from_env(/*agent_core_home_env*/ None)
            .expect("default Agent Core home");
        let mut expected = home_dir().expect("home dir");
        expected.push(".eda-agent-studio");
        expected.push("agent_core");
        let expected = AbsolutePathBuf::from_absolute_path(expected).expect("absolute home");
        assert_eq!(resolved, expected);
    }
}
