use crate::bespoke_event_handling::apply_bespoke_event_handling;
use crate::command_exec::CommandExecManager;
use crate::command_exec::StartCommandExecParams;
use crate::config_manager::ConfigManager;
use crate::error_code::INPUT_TOO_LARGE_ERROR_CODE;
use crate::error_code::invalid_params;
use crate::models::supported_models;
use crate::outgoing_message::ConnectionId;
use crate::outgoing_message::ConnectionRequestId;
use crate::outgoing_message::OutgoingMessageSender;
use crate::outgoing_message::RequestContext;
use crate::outgoing_message::ThreadScopedOutgoingMessageSender;
use crate::skills_watcher::SkillsWatcher;
use crate::thread_status::ThreadWatchManager;
use crate::thread_status::resolve_thread_status;
use chrono::Duration as ChronoDuration;
use chrono::SecondsFormat;
use agent_core_analytics::AnalyticsEventsClient;
use agent_core_analytics::AnalyticsJsonRpcError;
use agent_core_analytics::InputError;
use agent_core_analytics::TurnSteerRequestError;
use agent_core_app_server_protocol::Account;
use agent_core_app_server_protocol::AccountLoginCompletedNotification;
use agent_core_app_server_protocol::AccountTokenUsageDailyBucket;
use agent_core_app_server_protocol::AccountTokenUsageSummary;
use agent_core_app_server_protocol::AccountUpdatedNotification;
use agent_core_app_server_protocol::AddCreditsNudgeCreditType;
use agent_core_app_server_protocol::AddCreditsNudgeEmailStatus;
use agent_core_app_server_protocol::AdditionalContextEntry;
use agent_core_app_server_protocol::AdditionalContextKind;
use agent_core_app_server_protocol::AppListUpdatedNotification;
use agent_core_app_server_protocol::AppSummary;
use agent_core_app_server_protocol::AppTemplateSummary;
use agent_core_app_server_protocol::AppTemplateUnavailableReason;
use agent_core_app_server_protocol::AppsInstalledParams;
use agent_core_app_server_protocol::AppsInstalledResponse;
use agent_core_app_server_protocol::AppsListParams;
use agent_core_app_server_protocol::AppsListResponse;
use agent_core_app_server_protocol::AppsReadParams;
use agent_core_app_server_protocol::AppsReadResponse;
use agent_core_app_server_protocol::AskForApproval;
use agent_core_app_server_protocol::AuthMode;
use agent_core_app_server_protocol::CancelLoginAccountParams;
use agent_core_app_server_protocol::CancelLoginAccountResponse;
use agent_core_app_server_protocol::CancelLoginAccountStatus;
use agent_core_app_server_protocol::ClientInfo;
use agent_core_app_server_protocol::ClientRequest;
use agent_core_app_server_protocol::ClientResponsePayload;
use agent_core_app_server_protocol::CodexErrorInfo;
use agent_core_app_server_protocol::CollaborationModeListParams;
use agent_core_app_server_protocol::CollaborationModeListResponse;
use agent_core_app_server_protocol::CommandExecParams;
use agent_core_app_server_protocol::CommandExecResizeParams;
use agent_core_app_server_protocol::CommandExecTerminateParams;
use agent_core_app_server_protocol::CommandExecWriteParams;
use agent_core_app_server_protocol::ConfigWarningNotification;
use agent_core_app_server_protocol::ConsumeAccountRateLimitResetCreditOutcome;
use agent_core_app_server_protocol::ConsumeAccountRateLimitResetCreditParams;
use agent_core_app_server_protocol::ConsumeAccountRateLimitResetCreditResponse;
use agent_core_app_server_protocol::ConversationGitInfo;
use agent_core_app_server_protocol::ConversationSummary;
use agent_core_app_server_protocol::DeprecationNoticeNotification;
use agent_core_app_server_protocol::DynamicToolFunctionSpec;
use agent_core_app_server_protocol::DynamicToolNamespaceTool;
use agent_core_app_server_protocol::DynamicToolSpec;
use agent_core_app_server_protocol::EnvironmentAddParams;
use agent_core_app_server_protocol::EnvironmentAddResponse;
use agent_core_app_server_protocol::EnvironmentInfoParams;
use agent_core_app_server_protocol::EnvironmentInfoResponse;
use agent_core_app_server_protocol::EnvironmentShellInfo;
use agent_core_app_server_protocol::EnvironmentStatusKind;
use agent_core_app_server_protocol::EnvironmentStatusParams;
use agent_core_app_server_protocol::EnvironmentStatusResponse;
use agent_core_app_server_protocol::ExperimentalFeature as ApiExperimentalFeature;
use agent_core_app_server_protocol::ExperimentalFeatureListParams;
use agent_core_app_server_protocol::ExperimentalFeatureListResponse;
use agent_core_app_server_protocol::ExperimentalFeatureStage as ApiExperimentalFeatureStage;
use agent_core_app_server_protocol::FeedbackUploadParams;
use agent_core_app_server_protocol::FeedbackUploadResponse;
use agent_core_app_server_protocol::GetAccountParams;
use agent_core_app_server_protocol::GetAccountRateLimitsResponse;
use agent_core_app_server_protocol::GetAccountResponse;
use agent_core_app_server_protocol::GetAccountTokenUsageParams;
use agent_core_app_server_protocol::GetAccountTokenUsageResponse;
use agent_core_app_server_protocol::GetAuthStatusParams;
use agent_core_app_server_protocol::GetAuthStatusResponse;
use agent_core_app_server_protocol::GetConversationSummaryParams;
use agent_core_app_server_protocol::GetConversationSummaryResponse;
use agent_core_app_server_protocol::GetWorkspaceMessagesResponse;
use agent_core_app_server_protocol::GitDiffToRemoteParams;
use agent_core_app_server_protocol::GitDiffToRemoteResponse;
use agent_core_app_server_protocol::GitInfo as ApiGitInfo;
use agent_core_app_server_protocol::HookHandlerMetadata;
use agent_core_app_server_protocol::HookMetadata;
use agent_core_app_server_protocol::HooksListParams;
use agent_core_app_server_protocol::HooksListResponse;
use agent_core_app_server_protocol::InitializeParams;
use agent_core_app_server_protocol::InitializeResponse;
use agent_core_app_server_protocol::InstalledApp;
use agent_core_app_server_protocol::JSONRPCErrorError;
use agent_core_app_server_protocol::ListMcpServerStatusParams;
use agent_core_app_server_protocol::ListMcpServerStatusResponse;
use agent_core_app_server_protocol::LoginAccountParams;
use agent_core_app_server_protocol::LoginAccountResponse;
use agent_core_app_server_protocol::LoginApiKeyParams;
use agent_core_app_server_protocol::LoginAppBrand;
use agent_core_app_server_protocol::LogoutAccountResponse;
use agent_core_app_server_protocol::MarketplaceAddParams;
use agent_core_app_server_protocol::MarketplaceAddResponse;
use agent_core_app_server_protocol::MarketplaceInterface;
use agent_core_app_server_protocol::MarketplaceRemoveParams;
use agent_core_app_server_protocol::MarketplaceRemoveResponse;
use agent_core_app_server_protocol::MarketplaceUpgradeErrorInfo;
use agent_core_app_server_protocol::MarketplaceUpgradeParams;
use agent_core_app_server_protocol::MarketplaceUpgradeResponse;
use agent_core_app_server_protocol::McpResourceReadParams;
use agent_core_app_server_protocol::McpResourceReadResponse;
use agent_core_app_server_protocol::McpServerOauthClientRegistration;
use agent_core_app_server_protocol::McpServerOauthLoginCompletedNotification;
use agent_core_app_server_protocol::McpServerOauthLoginParams;
use agent_core_app_server_protocol::McpServerOauthLoginResponse;
use agent_core_app_server_protocol::McpServerRefreshResponse;
use agent_core_app_server_protocol::McpServerStatus;
use agent_core_app_server_protocol::McpServerStatusDetail;
use agent_core_app_server_protocol::McpServerToolCallParams;
use agent_core_app_server_protocol::McpServerToolCallResponse;
use agent_core_app_server_protocol::MemoryResetResponse;
use agent_core_app_server_protocol::MockExperimentalMethodParams;
use agent_core_app_server_protocol::MockExperimentalMethodResponse;
use agent_core_app_server_protocol::ModelListParams;
use agent_core_app_server_protocol::ModelListResponse;
use agent_core_app_server_protocol::ModelProviderError;
use agent_core_app_server_protocol::PermissionProfileListParams;
use agent_core_app_server_protocol::PermissionProfileListResponse;
use agent_core_app_server_protocol::PermissionProfileSummary;
use agent_core_app_server_protocol::PluginDetail;
use agent_core_app_server_protocol::PluginInstallParams;
use agent_core_app_server_protocol::PluginInstallResponse;
use agent_core_app_server_protocol::PluginInstalledParams;
use agent_core_app_server_protocol::PluginInstalledResponse;
use agent_core_app_server_protocol::PluginInterface;
use agent_core_app_server_protocol::PluginListMarketplaceKind;
use agent_core_app_server_protocol::PluginListParams;
use agent_core_app_server_protocol::PluginListResponse;
use agent_core_app_server_protocol::PluginMarketplaceEntry;
use agent_core_app_server_protocol::PluginReadParams;
use agent_core_app_server_protocol::PluginReadResponse;
use agent_core_app_server_protocol::PluginShareCheckoutParams;
use agent_core_app_server_protocol::PluginShareCheckoutResponse;
use agent_core_app_server_protocol::PluginShareContext;
use agent_core_app_server_protocol::PluginShareDeleteParams;
use agent_core_app_server_protocol::PluginShareDeleteResponse;
use agent_core_app_server_protocol::PluginShareDiscoverability;
use agent_core_app_server_protocol::PluginShareListItem;
use agent_core_app_server_protocol::PluginShareListParams;
use agent_core_app_server_protocol::PluginShareListResponse;
use agent_core_app_server_protocol::PluginSharePrincipal;
use agent_core_app_server_protocol::PluginSharePrincipalType;
use agent_core_app_server_protocol::PluginShareSaveParams;
use agent_core_app_server_protocol::PluginShareSaveResponse;
use agent_core_app_server_protocol::PluginShareTarget;
use agent_core_app_server_protocol::PluginShareUpdateDiscoverability;
use agent_core_app_server_protocol::PluginShareUpdateTargetsParams;
use agent_core_app_server_protocol::PluginShareUpdateTargetsResponse;
use agent_core_app_server_protocol::PluginSkillReadParams;
use agent_core_app_server_protocol::PluginSkillReadResponse;
use agent_core_app_server_protocol::PluginSource;
use agent_core_app_server_protocol::PluginSummary;
use agent_core_app_server_protocol::PluginUninstallParams;
use agent_core_app_server_protocol::PluginUninstallResponse;
use agent_core_app_server_protocol::RateLimitResetCredit;
use agent_core_app_server_protocol::RateLimitResetCreditStatus;
use agent_core_app_server_protocol::RateLimitResetCreditsSummary;
use agent_core_app_server_protocol::RateLimitResetType;
use agent_core_app_server_protocol::RequestId;
use agent_core_app_server_protocol::ReviewStartParams;
use agent_core_app_server_protocol::ReviewStartResponse;
use agent_core_app_server_protocol::ReviewTarget as ApiReviewTarget;
use agent_core_app_server_protocol::SandboxMode;
use agent_core_app_server_protocol::SendAddCreditsNudgeEmailParams;
use agent_core_app_server_protocol::SendAddCreditsNudgeEmailResponse;
use agent_core_app_server_protocol::ServerNotification;
use agent_core_app_server_protocol::SkillSummary;
use agent_core_app_server_protocol::SkillsConfigWriteParams;
use agent_core_app_server_protocol::SkillsConfigWriteResponse;
use agent_core_app_server_protocol::SkillsExtraRootsSetParams;
use agent_core_app_server_protocol::SkillsExtraRootsSetResponse;
use agent_core_app_server_protocol::SkillsListParams;
use agent_core_app_server_protocol::SkillsListResponse;
use agent_core_app_server_protocol::SortDirection;
use agent_core_app_server_protocol::Thread;
use agent_core_app_server_protocol::ThreadApproveGuardianDeniedActionParams;
use agent_core_app_server_protocol::ThreadApproveGuardianDeniedActionResponse;
use agent_core_app_server_protocol::ThreadArchiveParams;
use agent_core_app_server_protocol::ThreadArchiveResponse;
use agent_core_app_server_protocol::ThreadArchivedNotification;
use agent_core_app_server_protocol::ThreadBackgroundTerminal;
use agent_core_app_server_protocol::ThreadBackgroundTerminalsCleanParams;
use agent_core_app_server_protocol::ThreadBackgroundTerminalsCleanResponse;
use agent_core_app_server_protocol::ThreadBackgroundTerminalsListParams;
use agent_core_app_server_protocol::ThreadBackgroundTerminalsListResponse;
use agent_core_app_server_protocol::ThreadBackgroundTerminalsTerminateParams;
use agent_core_app_server_protocol::ThreadBackgroundTerminalsTerminateResponse;
use agent_core_app_server_protocol::ThreadClosedNotification;
use agent_core_app_server_protocol::ThreadCompactStartParams;
use agent_core_app_server_protocol::ThreadCompactStartResponse;
use agent_core_app_server_protocol::ThreadDecrementElicitationParams;
use agent_core_app_server_protocol::ThreadDecrementElicitationResponse;
use agent_core_app_server_protocol::ThreadDeleteParams;
use agent_core_app_server_protocol::ThreadDeleteResponse;
use agent_core_app_server_protocol::ThreadDeletedNotification;
use agent_core_app_server_protocol::ThreadEnvironment;
use agent_core_app_server_protocol::ThreadForkParams;
use agent_core_app_server_protocol::ThreadForkResponse;
use agent_core_app_server_protocol::ThreadGoal;
use agent_core_app_server_protocol::ThreadGoalClearParams;
use agent_core_app_server_protocol::ThreadGoalClearResponse;
use agent_core_app_server_protocol::ThreadGoalClearedNotification;
use agent_core_app_server_protocol::ThreadGoalGetParams;
use agent_core_app_server_protocol::ThreadGoalGetResponse;
use agent_core_app_server_protocol::ThreadGoalSetParams;
use agent_core_app_server_protocol::ThreadGoalSetResponse;
use agent_core_app_server_protocol::ThreadGoalStatus;
use agent_core_app_server_protocol::ThreadGoalUpdatedNotification;
use agent_core_app_server_protocol::ThreadHistoryBuilder;
use agent_core_app_server_protocol::ThreadIncrementElicitationParams;
use agent_core_app_server_protocol::ThreadIncrementElicitationResponse;
use agent_core_app_server_protocol::ThreadInjectItemsParams;
use agent_core_app_server_protocol::ThreadInjectItemsResponse;
use agent_core_app_server_protocol::ThreadItemEntry;
use agent_core_app_server_protocol::ThreadItemPayload;
use agent_core_app_server_protocol::ThreadItemsListParams;
use agent_core_app_server_protocol::ThreadItemsListResponse;
use agent_core_app_server_protocol::ThreadItemsReadParams;
use agent_core_app_server_protocol::ThreadItemsReadResponse;
use agent_core_app_server_protocol::ThreadListCwdFilter;
use agent_core_app_server_protocol::ThreadListParams;
use agent_core_app_server_protocol::ThreadListResponse;
use agent_core_app_server_protocol::ThreadLoadedListParams;
use agent_core_app_server_protocol::ThreadLoadedListResponse;
use agent_core_app_server_protocol::ThreadMemoryModeSetParams;
use agent_core_app_server_protocol::ThreadMemoryModeSetResponse;
use agent_core_app_server_protocol::ThreadMetadataGitInfoUpdateParams;
use agent_core_app_server_protocol::ThreadMetadataUpdateParams;
use agent_core_app_server_protocol::ThreadMetadataUpdateResponse;
use agent_core_app_server_protocol::ThreadNameUpdatedNotification;
use agent_core_app_server_protocol::ThreadProjectUpdatedNotification;
use agent_core_app_server_protocol::ThreadReadParams;
use agent_core_app_server_protocol::ThreadReadResponse;
use agent_core_app_server_protocol::ThreadRealtimeAppendAudioParams;
use agent_core_app_server_protocol::ThreadRealtimeAppendAudioResponse;
use agent_core_app_server_protocol::ThreadRealtimeAppendSpeechParams;
use agent_core_app_server_protocol::ThreadRealtimeAppendSpeechResponse;
use agent_core_app_server_protocol::ThreadRealtimeAppendTextParams;
use agent_core_app_server_protocol::ThreadRealtimeAppendTextResponse;
use agent_core_app_server_protocol::ThreadRealtimeListVoicesResponse;
use agent_core_app_server_protocol::ThreadRealtimeStartParams;
use agent_core_app_server_protocol::ThreadRealtimeStartResponse;
use agent_core_app_server_protocol::ThreadRealtimeStartTransport;
use agent_core_app_server_protocol::ThreadRealtimeStopParams;
use agent_core_app_server_protocol::ThreadRealtimeStopResponse;
use agent_core_app_server_protocol::ThreadResumeInitialTurnsPageParams;
use agent_core_app_server_protocol::ThreadResumeParams;
use agent_core_app_server_protocol::ThreadResumeResponse;
use agent_core_app_server_protocol::ThreadSearchOccurrence;
use agent_core_app_server_protocol::ThreadSearchOccurrencesParams;
use agent_core_app_server_protocol::ThreadSearchOccurrencesResponse;
use agent_core_app_server_protocol::ThreadSearchParams;
use agent_core_app_server_protocol::ThreadSearchResponse;
use agent_core_app_server_protocol::ThreadSearchResult;
use agent_core_app_server_protocol::ThreadSearchSortKey;
use agent_core_app_server_protocol::ThreadSearchTextRange;
use agent_core_app_server_protocol::ThreadSetNameParams;
use agent_core_app_server_protocol::ThreadSetNameResponse;
use agent_core_app_server_protocol::ThreadSettings;
use agent_core_app_server_protocol::ThreadSettingsUpdateParams;
use agent_core_app_server_protocol::ThreadSettingsUpdateResponse;
use agent_core_app_server_protocol::ThreadShellCommandParams;
use agent_core_app_server_protocol::ThreadShellCommandResponse;
use agent_core_app_server_protocol::ThreadSortKey;
use agent_core_app_server_protocol::ThreadSourceKind;
use agent_core_app_server_protocol::ThreadStartParams;
use agent_core_app_server_protocol::ThreadStartResponse;
use agent_core_app_server_protocol::ThreadStartedNotification;
use agent_core_app_server_protocol::ThreadStatus;
use agent_core_app_server_protocol::ThreadTimelineListParams;
use agent_core_app_server_protocol::ThreadTimelineListResponse;
use agent_core_app_server_protocol::ThreadTurnsListParams;
use agent_core_app_server_protocol::ThreadTurnsListResponse;
use agent_core_app_server_protocol::ThreadUnarchiveParams;
use agent_core_app_server_protocol::ThreadUnarchiveResponse;
use agent_core_app_server_protocol::ThreadUnarchivedNotification;
use agent_core_app_server_protocol::ThreadUnsubscribeParams;
use agent_core_app_server_protocol::ThreadUnsubscribeResponse;
use agent_core_app_server_protocol::ThreadUnsubscribeStatus;
use agent_core_app_server_protocol::Turn;
use agent_core_app_server_protocol::TurnEnvironmentParams;
use agent_core_app_server_protocol::TurnError;
use agent_core_app_server_protocol::TurnInterruptParams;
use agent_core_app_server_protocol::TurnInterruptResponse;
use agent_core_app_server_protocol::TurnItemsView;
use agent_core_app_server_protocol::TurnSettingsUpdateParams;
use agent_core_app_server_protocol::TurnSettingsUpdateResponse;
use agent_core_app_server_protocol::TurnSettingsUpdateStatus;
use agent_core_app_server_protocol::TurnStartParams;
use agent_core_app_server_protocol::TurnStartResponse;
use agent_core_app_server_protocol::TurnStatus;
use agent_core_app_server_protocol::TurnSteerParams;
use agent_core_app_server_protocol::TurnSteerResponse;
use agent_core_app_server_protocol::UserInput as V2UserInput;
use agent_core_app_server_protocol::WindowsSandboxReadiness;
use agent_core_app_server_protocol::WindowsSandboxReadinessResponse;
use agent_core_app_server_protocol::WindowsSandboxSetupCompletedNotification;
use agent_core_app_server_protocol::WindowsSandboxSetupMode;
use agent_core_app_server_protocol::WindowsSandboxSetupStartParams;
use agent_core_app_server_protocol::WindowsSandboxSetupStartResponse;
use agent_core_app_server_protocol::WorkspaceMessage;
use agent_core_app_server_protocol::WorkspaceMessageType;
use agent_core_arg0::Arg0DispatchPaths;
use agent_core_backend_client::AddCreditsNudgeCreditType as BackendAddCreditsNudgeCreditType;
use agent_core_backend_client::Client as BackendClient;
use agent_core_backend_client::CodexWorkspaceMessage as BackendWorkspaceMessage;
use agent_core_backend_client::CodexWorkspaceMessageType as BackendWorkspaceMessageType;
use agent_core_backend_client::CodexWorkspaceMessagesResponse as BackendWorkspaceMessagesResponse;
use agent_core_backend_client::ConsumeRateLimitResetCreditCode as BackendConsumeRateLimitResetCreditCode;
use agent_core_backend_client::RateLimitResetCreditDetails as BackendRateLimitResetCreditDetails;
use agent_core_backend_client::RateLimitResetCreditsDetails as BackendRateLimitResetCreditsDetails;
use agent_core_backend_client::RequestError as BackendRequestError;
use agent_core_backend_client::TokenUsageProfile;
use agent_core_chatgpt::connectors;
use agent_core_config::CloudConfigBundleLoadError;
use agent_core_config::CloudConfigBundleLoadErrorCode;
use agent_core_config::ConfigLayerStack;
use agent_core_config::loader::project_trust_key;
use agent_core_config::types::McpServerTransportConfig;
use agent_core_connectors::AppInfo;
use agent_core_core::CodexThread;
use agent_core_core::CodexThreadSettingsOverrides;
use agent_core_core::ForkSnapshot;
use agent_core_core::McpManager;
use agent_core_core::NewThread;
use agent_core_core::NotSubmittedReason;
#[cfg(test)]
use agent_core_core::SessionMeta;
use agent_core_core::StartThreadOptions;
use agent_core_core::SteerSubmission;
use agent_core_core::ThreadConfigSnapshot;
use agent_core_core::ThreadManager;
use agent_core_core::TurnInput;
use agent_core_core::TurnInputRequest;
use agent_core_core::TurnInputSubmission;
use agent_core_core::TurnStartOptions;
use agent_core_core::config::Config;
use agent_core_core::config::ConfigOverrides;
use agent_core_core::config::NetworkProxyAuditMetadata;
use agent_core_core::config::edit::ConfigEdit;
use agent_core_core::config::edit::ConfigEditsBuilder;
use agent_core_core::connectors::AccessibleConnectorsStatus;
use agent_core_core::exec::ExecCapturePolicy;
use agent_core_core::exec::ExecExpiration;
use agent_core_core::exec::ExecParams;
use agent_core_core::exec_env::create_env;
use agent_core_core::path_utils;
use agent_core_core::sandboxing::SandboxPermissions;
use agent_core_core::truncate_rollout_after_turn_id;
use agent_core_core::truncate_rollout_before_turn_id;
use agent_core_core::validate_environment_ids_and_cwds;
use agent_core_core::windows_sandbox::WindowsSandboxLevelExt;
use agent_core_core::windows_sandbox::WindowsSandboxSetupMode as CoreWindowsSandboxSetupMode;
use agent_core_core::windows_sandbox::WindowsSandboxSetupRequest;
use agent_core_core::windows_sandbox::sandbox_setup_is_complete;
use agent_core_core_plugins::PluginInstallError as CorePluginInstallError;
use agent_core_core_plugins::PluginInstallRequest;
use agent_core_core_plugins::PluginReadRequest;
use agent_core_core_plugins::PluginUninstallError as CorePluginUninstallError;
use agent_core_core_plugins::PluginsManager;
use agent_core_core_plugins::loader::load_plugin_apps;
use agent_core_core_plugins::manifest::PluginManifestInterface;
use agent_core_core_plugins::marketplace::MarketplaceError;
use agent_core_core_plugins::marketplace::MarketplacePluginSource;
use agent_core_core_plugins::marketplace_add::MarketplaceAddError;
use agent_core_core_plugins::marketplace_add::MarketplaceAddRequest;
use agent_core_core_plugins::marketplace_add::add_marketplace as add_marketplace_to_codex_home;
use agent_core_core_plugins::marketplace_remove::MarketplaceRemoveError;
use agent_core_core_plugins::marketplace_remove::MarketplaceRemoveRequest as CoreMarketplaceRemoveRequest;
use agent_core_core_plugins::marketplace_remove::remove_marketplace;
use agent_core_core_plugins::remote::RemoteMarketplace;
use agent_core_core_plugins::remote::RemoteMarketplaceSource;
use agent_core_core_plugins::remote::RemotePluginCatalogError;
use agent_core_core_plugins::remote::RemotePluginDetail as RemoteCatalogPluginDetail;
use agent_core_core_plugins::remote::RemotePluginServiceConfig;
use agent_core_core_plugins::remote::RemotePluginShareContext as RemoteCatalogPluginShareContext;
use agent_core_core_plugins::remote::RemotePluginSummary as RemoteCatalogPluginSummary;
use agent_core_exec_server::EnvironmentManager;
use agent_core_exec_server::EnvironmentObservedStatus;
use agent_core_exec_server::LOCAL_ENVIRONMENT_ID;
use agent_core_exec_server::LOCAL_FS;
use agent_core_features::FEATURES;
use agent_core_features::Feature;
use agent_core_features::Stage;
use agent_core_feedback::CodexFeedback;
use agent_core_feedback::FeedbackAttachmentPath;
use agent_core_feedback::FeedbackUploadOptions;
use agent_core_git_utils::git_diff_to_remote;
use agent_core_git_utils::resolve_root_git_project_for_trust;
use agent_core_login::AuthManager;
use agent_core_login::CODEX_OPEN_APP_URL;
use agent_core_login::CodexAuth;
use agent_core_login::LoginSuccessPage;
use agent_core_login::LoginSuccessPageBrand;
use agent_core_login::ServerOptions as LoginServerOptions;
use agent_core_login::ShutdownHandle;
use agent_core_login::complete_device_code_login;
use agent_core_login::login_with_api_key;
use agent_core_login::login_with_bedrock_api_key;
use agent_core_login::oauth_client_id;
use agent_core_login::request_device_code;
use agent_core_login::run_login_server;
use agent_core_mcp::McpRuntimeContext;
use agent_core_mcp::McpServerStatusSnapshot;
use agent_core_mcp::McpSnapshotDetail;
use agent_core_mcp::collect_mcp_server_status_snapshot_with_detail;
use agent_core_mcp::discover_supported_scopes;
use agent_core_mcp::read_mcp_resource as read_mcp_resource_without_thread;
use agent_core_mcp::resolve_oauth_scopes;
use agent_core_memories_write::clear_memory_roots_contents;
use agent_core_model_provider::create_model_provider;
use agent_core_models_manager::collaboration_mode_presets::builtin_collaboration_mode_presets;
use agent_core_protocol::ThreadId;
use agent_core_protocol::config_types::CollaborationMode;
use agent_core_protocol::config_types::ForcedLoginMethod;
use agent_core_protocol::config_types::Personality;
use agent_core_protocol::config_types::ReasoningSummary;
use agent_core_protocol::config_types::TrustLevel;
use agent_core_protocol::config_types::WindowsSandboxLevel;
use agent_core_protocol::error::CodexErr;
use agent_core_protocol::error::Result as CodexResult;
use agent_core_protocol::models::ResponseItem;
use agent_core_protocol::openai_models::ReasoningEffort;
use agent_core_protocol::protocol::AdditionalContextEntry as CoreAdditionalContextEntry;
use agent_core_protocol::protocol::AdditionalContextKind as CoreAdditionalContextKind;
use agent_core_protocol::protocol::AgentStatus;
use agent_core_protocol::protocol::ConversationAudioParams;
use agent_core_protocol::protocol::ConversationSpeechParams;
use agent_core_protocol::protocol::ConversationStartParams;
use agent_core_protocol::protocol::ConversationStartTransport;
use agent_core_protocol::protocol::ConversationTextParams;
use agent_core_protocol::protocol::EnvironmentConfigState;
use agent_core_protocol::protocol::EventMsg;
use agent_core_protocol::protocol::McpAuthStatus as CoreMcpAuthStatus;
use agent_core_protocol::protocol::Op;
use agent_core_protocol::protocol::RealtimeVoicesList;
use agent_core_protocol::protocol::ReviewRequest;
use agent_core_protocol::protocol::ReviewTarget as CoreReviewTarget;
use agent_core_protocol::protocol::SessionConfiguredEvent;
#[cfg(test)]
use agent_core_protocol::protocol::SessionMetaLine;
use agent_core_protocol::protocol::TurnEnvironmentRequest;
use agent_core_protocol::protocol::W3cTraceContext;
use agent_core_protocol::user_input::MAX_USER_INPUT_TEXT_CHARS;
use agent_core_protocol::user_input::UserInput as CoreInputItem;
use agent_core_rmcp_client::McpOAuthClientRegistration;
use agent_core_rmcp_client::StreamableHttpRedirectMode;
use agent_core_rmcp_client::perform_oauth_login_return_url;
use agent_core_rollout::InitialHistory;
use agent_core_rollout::ResumedHistory;
use agent_core_rollout::RolloutItem;
use agent_core_rollout::persisted_rollout_item;
use agent_core_rollout::state_db::StateDbHandle;
use agent_core_rollout::state_db::reconcile_rollout;
use agent_core_state::ThreadMetadata;
use agent_core_state::log_db::LogDbLayer;
use agent_core_thread_store::ArchiveThreadParams as StoreArchiveThreadParams;
use agent_core_thread_store::ArchiveThreadsParams as StoreArchiveThreadsParams;
use agent_core_thread_store::ClearableField as StoreClearableField;
use agent_core_thread_store::DeleteThreadsParams as StoreDeleteThreadsParams;
use agent_core_thread_store::GitInfoPatch as StoreGitInfoPatch;
use agent_core_thread_store::ItemSortKey as StoreItemSortKey;
use agent_core_thread_store::ListItemsParams as StoreListItemsParams;
use agent_core_thread_store::ListItemsPosition as StoreListItemsPosition;
use agent_core_thread_store::ListThreadsParams as StoreListThreadsParams;
use agent_core_thread_store::ListTimelineParams as StoreListTimelineParams;
use agent_core_thread_store::ListTurnsParams as StoreListTurnsParams;
use agent_core_thread_store::LoadThreadHistoryParams as StoreLoadThreadHistoryParams;
use agent_core_thread_store::LocalThreadStore;
use agent_core_thread_store::ReadThreadByRolloutPathParams as StoreReadThreadByRolloutPathParams;
use agent_core_thread_store::ReadThreadParams as StoreReadThreadParams;
use agent_core_thread_store::SearchThreadOccurrencesParams as StoreSearchThreadOccurrencesParams;
use agent_core_thread_store::SearchThreadsParams as StoreSearchThreadsParams;
use agent_core_thread_store::SortDirection as StoreSortDirection;
use agent_core_thread_store::StoredThread;
use agent_core_thread_store::StoredTurn;
use agent_core_thread_store::StoredTurnItemsView;
use agent_core_thread_store::StoredTurnStatus;
use agent_core_thread_store::ThreadMetadataPatch as StoreThreadMetadataPatch;
use agent_core_thread_store::ThreadRelationFilter as StoreThreadRelationFilter;
use agent_core_thread_store::ThreadSortKey as StoreThreadSortKey;
use agent_core_thread_store::ThreadStore;
use agent_core_thread_store::ThreadStoreError;
use agent_core_utils_absolute_path::AbsolutePathBuf;
use agent_core_utils_pty::DEFAULT_OUTPUT_BYTES_CAP;
use std::collections::BTreeMap;
use std::collections::HashMap;
use std::collections::HashSet;
use std::io::Error as IoError;
use std::path::Path;
use std::path::PathBuf;
use std::result::Result;
use std::sync::Arc;
use std::time::Duration;
use std::time::Instant;
use tokio::sync::Mutex;
use tokio::sync::SemaphorePermit;
use tokio::sync::broadcast;
use tokio::sync::oneshot;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use tokio_util::sync::DropGuard;
use tokio_util::task::TaskTracker;
use toml::Value as TomlValue;

use self::thread_list_state::ThreadListState;
use tracing::Instrument;
use tracing::error;
use tracing::info;
use tracing::warn;
use uuid::Uuid;

#[cfg(test)]
use agent_core_app_server_protocol::ServerRequest;

pub(crate) mod account_processor;
mod apps_processor;
mod bedrock_auth;
mod catalog_processor;
mod command_exec_processor;
pub(crate) mod config_processor;
#[cfg(test)]
#[path = "request_processors/config_reload_tests.rs"]
mod config_reload_tests;
mod diagnostics;
mod environment_processor;
mod feedback_doctor_report;
mod feedback_processor;
mod feedback_rollout_history;
mod feedback_thread_index;
mod fs_processor;
mod git_processor;
mod initialize_processor;
mod marketplace_processor;
mod mcp_event_stream;
mod mcp_processor;
mod memory_status;
mod persisted_resume_settings;
mod plugins;
mod process_exec_processor;
mod projects;
mod remote_control_processor;
mod rollout;
mod search;
mod thread_attachments;
mod thread_enrichment;
mod thread_fork_goal;
mod thread_input;
pub(crate) mod thread_list_state;
mod thread_memory;
mod thread_processor;
mod thread_queue_processor;
mod thread_read_state;
mod thread_sections;
mod token_usage_replay;
mod turn_processor;
mod windows_sandbox_processor;

pub(crate) use account_processor::AccountRequestProcessor;
pub(crate) use apps_processor::AppsRequestProcessor;
pub(crate) use catalog_processor::CatalogRequestProcessor;
pub(crate) use command_exec_processor::CommandExecRequestProcessor;
pub(crate) use config_processor::ConfigRequestProcessor;
pub(crate) use diagnostics::read_server_diagnostics;
pub(crate) use environment_processor::EnvironmentRequestProcessor;
pub(crate) use feedback_processor::FeedbackRequestProcessor;
pub(crate) use fs_processor::FsRequestProcessor;
pub(crate) use git_processor::GitRequestProcessor;
pub(crate) use initialize_processor::InitializeRequestProcessor;
pub(crate) use marketplace_processor::MarketplaceRequestProcessor;
pub(crate) use mcp_event_stream::McpEventStreamReady;
pub(crate) use mcp_event_stream::McpEventStreams;
pub(crate) use mcp_processor::McpRequestProcessor;
pub(crate) use plugins::PluginRequestProcessor;
pub(crate) use process_exec_processor::ProcessExecRequestProcessor;
pub(crate) use projects::ProjectRequestProcessor;
pub(crate) use remote_control_processor::RemoteControlRequestProcessor;
pub(crate) use search::SearchRequestProcessor;
pub(crate) use thread_goal_processor::ThreadGoalRequestProcessor;
pub(crate) use thread_processor::ThreadRequestProcessor;
pub(crate) use thread_processor::ThreadResumeTarget;
pub(crate) use thread_processor::ThreadSearchDelivery;
pub(crate) use thread_queue_processor::ThreadQueueRequestProcessor;
pub(crate) use turn_processor::TurnRequestProcessor;
pub(crate) use windows_sandbox_processor::WindowsSandboxRequestProcessor;

use crate::error_code::internal_error;
use crate::error_code::invalid_request;
use crate::filters::compute_source_filters;
use crate::filters::source_kind_matches;
use crate::thread_state::ConnectionCapabilities;
use crate::thread_state::PendingThreadUnloads;
use crate::thread_state::ThreadListenerCommand;
use crate::thread_state::ThreadState;
use crate::thread_state::ThreadStateManager;
use token_usage_replay::restored_token_usage_turn_id;
use token_usage_replay::send_thread_token_usage_update_to_connection;

pub(crate) fn apply_live_thread_settings(
    thread: &mut Thread,
    loaded_thread: &CodexThread,
    config_snapshot: &ThreadConfigSnapshot,
) {
    apply_thread_view_settings(
        thread,
        loaded_thread,
        config_snapshot.model.clone(),
        config_snapshot.reasoning_effort.clone(),
        config_snapshot
            .environment_selections()
            .iter()
            .map(Into::into)
            .collect(),
    );
}

fn apply_thread_view_settings(
    thread: &mut Thread,
    loaded_thread: &CodexThread,
    model: String,
    reasoning_effort: Option<ReasoningEffort>,
    environments: Vec<ThreadEnvironment>,
) {
    thread.daybreak_program_propagation_enrolled =
        Some(loaded_thread.daybreak_program_propagation_enrolled());
    thread.model = Some(model);
    thread.reasoning_effort = reasoning_effort;
    thread.environments = Some(environments);
}

fn resolve_request_cwd(cwd: Option<PathBuf>) -> Result<Option<AbsolutePathBuf>, JSONRPCErrorError> {
    cwd.map(|cwd| {
        AbsolutePathBuf::relative_to_current_dir(path_utils::normalize_for_native_workdir(cwd))
            .map_err(|err| invalid_request(format!("invalid cwd: {err}")))
    })
    .transpose()
}

fn resolve_turn_environment_requests(
    thread_manager: &ThreadManager,
    environments: Option<Vec<TurnEnvironmentParams>>,
) -> Result<Option<Vec<TurnEnvironmentRequest>>, JSONRPCErrorError> {
    let Some(environments) = environments else {
        return Ok(None);
    };
    let mut requests = Vec::with_capacity(environments.len());
    for environment in environments {
        let environment_id = environment.environment_id;
        let cwd = environment
            .cwd
            .to_inferred_path_uri()
            .ok_or_else(|| {
                invalid_request(format!(
                    "invalid cwd for environment `{environment_id}`: path `{}` does not use absolute POSIX or Windows path syntax",
                    environment.cwd
                ))
            })?;
        let workspace_roots = environment
            .runtime_workspace_roots
            .map(|roots| {
                let mut resolved_roots = Vec::new();
                for root in roots {
                    let root = root.to_inferred_path_uri().ok_or_else(|| {
                        invalid_request(format!(
                            "invalid runtime workspace root for environment `{environment_id}`: path `{root}` does not use absolute POSIX or Windows path syntax"
                        ))
                    })?;
                    if !resolved_roots.contains(&root) {
                        resolved_roots.push(root);
                    }
                }
                Ok::<_, JSONRPCErrorError>(resolved_roots)
            })
            .transpose()?
            .unwrap_or_else(|| vec![cwd.clone()]);
        requests.push(TurnEnvironmentRequest {
            environment_id,
            cwd,
            workspace_roots,
            config: EnvironmentConfigState::FromThread,
        });
    }
    validate_environment_ids_and_cwds(
        &thread_manager.environment_manager(),
        requests
            .iter()
            .map(|request| (request.environment_id.as_str(), &request.cwd)),
    )
    .map_err(environment_selection_error)?;
    Ok(Some(requests))
}

/// Project-local layers cannot define providers, so explicit selectors can use the startup map.
fn config_for_provider(
    startup: &Arc<Config>,
    provider_id: &str,
) -> Result<Arc<Config>, JSONRPCErrorError> {
    if startup.model_provider_id == provider_id {
        return Ok(Arc::clone(startup));
    }
    let provider = startup.model_providers.get(provider_id).ok_or_else(|| {
        model_provider_error(&ModelProviderError::ModelProviderNotConfigured {
            model_provider: provider_id.to_owned(),
        })
    })?;
    let mut config = startup.as_ref().clone();
    config.model_provider_id = provider_id.to_owned();
    config.model_provider = provider.clone();
    Ok(Arc::new(config))
}

fn resolve_runtime_workspace_roots(workspace_roots: Vec<AbsolutePathBuf>) -> Vec<AbsolutePathBuf> {
    let mut resolved_roots = Vec::new();
    for root in workspace_roots {
        if !resolved_roots.iter().any(|existing| existing == &root) {
            resolved_roots.push(root);
        }
    }
    resolved_roots
}

pub(crate) mod config_errors;
mod request_errors;
mod thread_delete;
mod thread_goal_processor;
mod thread_lifecycle;
mod thread_resume_redaction;
mod thread_summary;

use self::config_errors::*;
use self::request_errors::*;
use self::thread_goal_processor::api_thread_goal_from_state;
use self::thread_lifecycle::*;
use self::thread_resume_redaction::*;
use self::thread_summary::*;

pub(crate) use self::thread_lifecycle::populate_thread_turns_from_history;
pub(crate) use self::thread_summary::thread_settings_from_config_snapshot;

pub(crate) fn build_legacy_api_turns_from_rollout_items(items: &[RolloutItem]) -> Vec<Turn> {
    let mut builder = ThreadHistoryBuilder::new();
    for item in items {
        if let Some(item) =
            persisted_rollout_item(item, agent_core_protocol::protocol::ThreadHistoryMode::Legacy)
        {
            builder.handle_rollout_item(item.as_ref());
        }
    }
    builder.finish()
}
