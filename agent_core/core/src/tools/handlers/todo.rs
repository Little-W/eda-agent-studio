use crate::function_tool::FunctionCallError;
use crate::tools::context::ToolInvocation;
use crate::tools::context::ToolOutput;
use crate::tools::context::ToolPayload;
use crate::tools::context::boxed_tool_output;
use crate::tools::handlers::todo_spec::TODO_READ_TOOL_NAME;
use crate::tools::handlers::todo_spec::TODO_WRITE_TOOL_NAME;
use crate::tools::handlers::todo_spec::create_todo_read_tool;
use crate::tools::handlers::todo_spec::create_todo_write_tool;
use crate::tools::registry::CoreToolRuntime;
use crate::tools::registry::ToolExecutor;
use agent_core_code_mode::CodeModeToolResult;
use agent_core_protocol::config_types::ModeKind;
use agent_core_protocol::models::FunctionCallOutputPayload;
use agent_core_protocol::models::ResponseInputItem;
use agent_core_protocol::plan_tool::PlanItemArg;
use agent_core_protocol::plan_tool::StepStatus;
use agent_core_protocol::plan_tool::UpdatePlanArgs;
use agent_core_protocol::protocol::EventMsg;
use agent_core_tools::ToolName;
use agent_core_tools::ToolSpec;
use serde::Deserialize;
use serde::Serialize;
use serde_json::Value as JsonValue;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TodoStatus {
    Pending,
    InProgress,
    Completed,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TodoPriority {
    High,
    #[default]
    Medium,
    Low,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TodoItem {
    pub id: String,
    pub content: String,
    pub status: TodoStatus,
    #[serde(default)]
    pub priority: TodoPriority,
}

#[derive(Debug, Clone, Deserialize)]
struct TodoWriteArgs {
    #[serde(default)]
    explanation: Option<String>,
    todos: Vec<TodoItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TodoSummary {
    total: usize,
    pending: usize,
    in_progress: usize,
    completed: usize,
    cancelled: usize,
}

#[derive(Debug, Clone, Serialize)]
struct TodoToolResponse {
    todos: Vec<TodoItem>,
    summary: TodoSummary,
}

pub struct TodoWriteHandler;
pub struct TodoReadHandler;

struct TodoJsonToolOutput {
    payload: TodoToolResponse,
}

impl TodoSummary {
    fn from_items(items: &[TodoItem]) -> Self {
        let mut pending = 0;
        let mut in_progress = 0;
        let mut completed = 0;
        let mut cancelled = 0;
        for item in items {
            match item.status {
                TodoStatus::Pending => pending += 1,
                TodoStatus::InProgress => in_progress += 1,
                TodoStatus::Completed => completed += 1,
                TodoStatus::Cancelled => cancelled += 1,
            }
        }
        Self {
            total: items.len(),
            pending,
            in_progress,
            completed,
            cancelled,
        }
    }
}

impl ToolOutput for TodoJsonToolOutput {
    fn log_output(&self) -> String {
        serde_json::to_string(&self.payload).unwrap_or_else(|_| "{}".to_string())
    }

    fn success_for_logging(&self) -> bool {
        true
    }

    fn to_response_item(&self, call_id: &str, _payload: &ToolPayload) -> ResponseInputItem {
        let mut output = FunctionCallOutputPayload::from_text(self.log_output());
        output.success = Some(true);
        ResponseInputItem::FunctionCallOutput {
            call_id: call_id.to_string(),
            output,
        }
    }

    fn code_mode_result(&self, _payload: &ToolPayload) -> CodeModeToolResult {
        CodeModeToolResult::from(
            serde_json::to_value(&self.payload)
                .unwrap_or_else(|_| JsonValue::Object(serde_json::Map::new())),
        )
    }
}

impl ToolExecutor<ToolInvocation> for TodoWriteHandler {
    fn tool_name(&self) -> ToolName {
        ToolName::plain(TODO_WRITE_TOOL_NAME)
    }

    fn spec(&self) -> ToolSpec {
        create_todo_write_tool()
    }

    fn handle(&self, invocation: ToolInvocation) -> agent_core_tools::ToolExecutorFuture<'_> {
        Box::pin(self.handle_call(invocation))
    }
}

impl TodoWriteHandler {
    async fn handle_call(
        &self,
        invocation: ToolInvocation,
    ) -> Result<Box<dyn ToolOutput>, FunctionCallError> {
        let ToolInvocation {
            session,
            turn,
            payload,
            ..
        } = invocation;

        let arguments = match payload {
            ToolPayload::Function { arguments } => arguments,
            _ => {
                return Err(FunctionCallError::RespondToModel(
                    "todo_write handler received unsupported payload".to_string(),
                ));
            }
        };

        if turn.mode() == ModeKind::Plan {
            return Err(FunctionCallError::RespondToModel(
                "todo_write is a TODO/checklist tool and is not allowed in Plan mode".to_string(),
            ));
        }

        let args = serde_json::from_str::<TodoWriteArgs>(&arguments).map_err(|e| {
            FunctionCallError::RespondToModel(format!("failed to parse todo_write arguments: {e}"))
        })?;

        let mut normalized = Vec::with_capacity(args.todos.len());
        for mut item in args.todos {
            item.id = item.id.trim().to_string();
            item.content = item.content.trim().to_string();
            if item.id.is_empty() || item.content.is_empty() {
                continue;
            }
            normalized.push(item);
        }

        session.set_todo_items(normalized.clone()).await;

        let plan_items: Vec<PlanItemArg> = normalized
            .iter()
            .filter(|item| item.status != TodoStatus::Cancelled)
            .map(|item| PlanItemArg {
                step: item.content.clone(),
                status: match item.status {
                    TodoStatus::Pending => StepStatus::Pending,
                    TodoStatus::InProgress => StepStatus::InProgress,
                    TodoStatus::Completed => StepStatus::Completed,
                    TodoStatus::Cancelled => StepStatus::Completed,
                },
            })
            .collect();

        session
            .send_event(
                turn.as_ref(),
                EventMsg::PlanUpdate(UpdatePlanArgs {
                    explanation: args.explanation,
                    plan: plan_items,
                }),
            )
            .await;

        let summary = TodoSummary::from_items(&normalized);
        Ok(boxed_tool_output(TodoJsonToolOutput {
            payload: TodoToolResponse {
                todos: normalized,
                summary,
            },
        }))
    }
}

impl CoreToolRuntime for TodoWriteHandler {
    fn is_builtin_control_tool(&self) -> bool {
        true
    }
}

impl ToolExecutor<ToolInvocation> for TodoReadHandler {
    fn tool_name(&self) -> ToolName {
        ToolName::plain(TODO_READ_TOOL_NAME)
    }

    fn spec(&self) -> ToolSpec {
        create_todo_read_tool()
    }

    fn handle(&self, invocation: ToolInvocation) -> agent_core_tools::ToolExecutorFuture<'_> {
        Box::pin(self.handle_call(invocation))
    }
}

impl TodoReadHandler {
    async fn handle_call(
        &self,
        invocation: ToolInvocation,
    ) -> Result<Box<dyn ToolOutput>, FunctionCallError> {
        let ToolInvocation { session, .. } = invocation;
        let todos = session.todo_items().await;
        let summary = TodoSummary::from_items(&todos);
        Ok(boxed_tool_output(TodoJsonToolOutput {
            payload: TodoToolResponse { todos, summary },
        }))
    }
}

impl CoreToolRuntime for TodoReadHandler {
    fn is_builtin_control_tool(&self) -> bool {
        true
    }
}
