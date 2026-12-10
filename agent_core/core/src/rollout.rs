use crate::config::Config;
pub use agent_core_rollout::ARCHIVED_SESSIONS_SUBDIR;
pub use agent_core_rollout::Cursor;
pub use agent_core_rollout::INTERACTIVE_SESSION_SOURCES;
pub use agent_core_rollout::RolloutRecorder;
pub use agent_core_rollout::RolloutRecorderParams;
pub use agent_core_rollout::SESSIONS_SUBDIR;
pub use agent_core_rollout::SessionMeta;
pub use agent_core_rollout::SortDirection;
pub use agent_core_rollout::ThreadItem;
pub use agent_core_rollout::ThreadSortKey;
pub use agent_core_rollout::ThreadsPage;
pub use agent_core_rollout::append_thread_name;
pub use agent_core_rollout::find_archived_thread_path_by_id_str;
#[deprecated(note = "use find_thread_path_by_id_str")]
pub use agent_core_rollout::find_conversation_path_by_id_str;
pub use agent_core_rollout::find_thread_meta_by_name_str;
pub use agent_core_rollout::find_thread_name_by_id;
pub use agent_core_rollout::find_thread_names_by_ids;
pub use agent_core_rollout::find_thread_path_by_id_str;
pub use agent_core_rollout::parse_cursor;
pub use agent_core_rollout::read_head_for_summary;
pub use agent_core_rollout::read_session_meta_line;
pub use agent_core_rollout::rollout_date_parts;

impl agent_core_rollout::RolloutConfigView for Config {
    fn agent_core_home(&self) -> &std::path::Path {
        self.agent_core_home.as_path()
    }

    fn sqlite_config(&self) -> &agent_core_state::SqliteConfig {
        self.sqlite_config()
    }

    fn cwd(&self) -> &std::path::Path {
        self.cwd.as_path()
    }

    fn model_provider_id(&self) -> &str {
        self.model_provider_id.as_str()
    }

    fn generate_memories(&self) -> bool {
        self.memories.generate_memories
    }
}

pub(crate) mod list {
    pub use agent_core_rollout::find_thread_path_by_id_str;
}

#[cfg(test)]
pub(crate) mod recorder {
    pub use agent_core_rollout::RolloutRecorder;
}

pub(crate) use crate::session_rollout_init_error::map_session_init_error;

pub(crate) mod truncation {
    pub(crate) use crate::thread_rollout_truncation::*;
}
