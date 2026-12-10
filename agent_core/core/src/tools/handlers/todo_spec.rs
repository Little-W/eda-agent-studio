use agent_core_tools::JsonSchema;
use agent_core_tools::ResponsesApiTool;
use agent_core_tools::ToolSpec;
use serde_json::json;
use std::collections::BTreeMap;

pub const TODO_WRITE_TOOL_NAME: &str = "todo_write";
pub const TODO_READ_TOOL_NAME: &str = "todo_read";

pub fn create_todo_write_tool() -> ToolSpec {
    let todo_item_properties = BTreeMap::from([
        (
            "id".to_string(),
            JsonSchema::string(Some("Unique identifier for the todo item.".to_string())),
        ),
        (
            "content".to_string(),
            JsonSchema::string(Some("Brief description of the task.".to_string())),
        ),
        (
            "status".to_string(),
            JsonSchema::string_enum(
                vec![
                    json!("pending"),
                    json!("in_progress"),
                    json!("completed"),
                    json!("cancelled"),
                ],
                Some(
                    "Current status of the task: pending, in_progress, completed, or cancelled."
                        .to_string(),
                ),
            ),
        ),
        (
            "priority".to_string(),
            JsonSchema::string_enum(
                vec![json!("high"), json!("medium"), json!("low")],
                Some("Priority level of the task: high, medium, or low.".to_string()),
            ),
        ),
    ]);

    let properties = BTreeMap::from([
        (
            "explanation".to_string(),
            JsonSchema::string(Some(
                "Optional concise explanation of what changed in the todo list.".to_string(),
            )),
        ),
        (
            "todos".to_string(),
            JsonSchema::array(
                JsonSchema::object(
                    todo_item_properties,
                    Some(vec![
                        "id".to_string(),
                        "content".to_string(),
                        "status".to_string(),
                    ]),
                    Some(false.into()),
                ),
                Some("The complete updated todo list for this session.".to_string()),
            ),
        ),
    ]);

    ToolSpec::Function(ResponsesApiTool {
        name: TODO_WRITE_TOOL_NAME.to_string(),
        description: r#"Create or update the structured todo list for the current session.
Use this tool proactively for multi-step engineering, EDA, or verification tasks to track progress clearly.
Each item has an `id`, `content`, `status` (`pending`, `in_progress`, `completed`, `cancelled`), and optional `priority` (`high`, `medium`, `low`).
Keep at most one task `in_progress` at a time and mark tasks `completed` immediately after finishing them."#
            .to_string(),
        strict: false,
        defer_loading: None,
        parameters: JsonSchema::object(
            properties,
            Some(vec!["todos".to_string()]),
            Some(false.into()),
        ),
        output_schema: None,
    })
}

pub fn create_todo_read_tool() -> ToolSpec {
    ToolSpec::Function(ResponsesApiTool {
        name: TODO_READ_TOOL_NAME.to_string(),
        description: r#"Read the current session's structured todo list, including item IDs, descriptions, statuses, priorities, and completion counts.
Call this tool after context compaction or before continuing multi-step work to stay aligned with remaining tasks."#
            .to_string(),
        strict: false,
        defer_loading: None,
        parameters: JsonSchema::object(BTreeMap::new(), Some(Vec::new()), Some(false.into())),
        output_schema: None,
    })
}
