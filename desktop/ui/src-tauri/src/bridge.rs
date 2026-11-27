use crate::{
    board_assist, board_models,
    board_runs::{BoardRuns, RunId},
    board_speech,
    credential::Key,
};
use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Request {
    Settings,
    BoardSpeechKey {},
    OpenaiKey {},
    ListBoardModels {},
    SaveOpenaiKey {
        value: String,
    },
    RemoveOpenaiKey {},
    AssistBoard {
        run_id: RunId,
        mode: board_assist::Mode,
        text: String,
        context: String,
        #[serde(default, deserialize_with = "board_models::deserialize_selection")]
        model: Option<String>,
        #[serde(default, deserialize_with = "board_models::deserialize_selection")]
        effort: Option<String>,
        #[serde(default)]
        icons: Vec<String>,
    },
    CancelBoardAssist {
        run_id: RunId,
    },
    SaveProjectKey {
        value: String,
    },
    RemoveProjectKey {},
}

fn to_value(value: impl serde::Serialize) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|_| "Could not send the desktop response.".into())
}

fn handle(request: Request) -> Result<Value, String> {
    match request {
        Request::Settings => Ok(serde_json::json!({ "projectKey": Key::Soniox.saved_label()? })),
        Request::BoardSpeechKey {} => to_value(board_speech::temporary_key(&Key::Soniox.read()?)?),
        Request::OpenaiKey {} => to_value(Key::OpenAi.saved_label()?),
        Request::ListBoardModels {} => to_value(board_models::list()?),
        Request::SaveOpenaiKey { value } => {
            Key::OpenAi.store(&value)?;
            Ok(Value::Bool(true))
        }
        Request::RemoveOpenaiKey {} => {
            Key::OpenAi.remove()?;
            Ok(Value::Bool(false))
        }
        Request::SaveProjectKey { value } => {
            Key::Soniox.store(&value)?;
            to_value(Key::Soniox.saved_label()?)
        }
        Request::RemoveProjectKey {} => {
            Key::Soniox.remove()?;
            Ok(Value::Null)
        }
        Request::AssistBoard { .. } | Request::CancelBoardAssist { .. } => {
            unreachable!("async board request")
        }
    }
}

#[tauri::command]
pub(super) async fn voice_bridge(app: AppHandle, request: Request) -> Result<Value, String> {
    match request {
        Request::AssistBoard {
            run_id,
            mode,
            text,
            context,
            model,
            effort,
            icons,
        } => {
            app.state::<BoardRuns>()
                .run(run_id, async move {
                    to_value(
                        board_assist::help(
                            model.as_deref(),
                            effort.as_deref(),
                            mode,
                            &text,
                            &context,
                            &icons,
                        )
                        .await?,
                    )
                })
                .await
        }
        Request::CancelBoardAssist { run_id } => {
            app.state::<BoardRuns>().cancel(run_id);
            Ok(Value::Null)
        }
        request => tauri::async_runtime::spawn_blocking(move || handle(request))
            .await
            .map_err(|_| "A Voice Bridge task was interrupted.".to_owned())?,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn translator_operations_are_unavailable() {
        for action in [
            "devices",
            "start_zoom",
            "start_preview",
            "choose_audio",
            "clone_voice",
            "read_key",
        ] {
            assert!(serde_json::from_value::<Request>(json!({ "action": action })).is_err());
        }
    }

    #[test]
    fn openai_ipc_accepts_status_and_diagram_requests_without_key_reads_or_endpoints() {
        let id = "c0ffee00-0000-4000-8000-000000000001";
        assert!(matches!(
            serde_json::from_value::<Request>(json!({"action":"openai_key"})).unwrap(),
            Request::OpenaiKey {}
        ));
        assert!(matches!(
            serde_json::from_value::<Request>(json!({"action":"list_board_models"})).unwrap(),
            Request::ListBoardModels {}
        ));
        assert!(matches!(
            serde_json::from_value::<Request>(json!({
                "action":"assist_board","run_id":id,"mode":"diagram","text":"base de datos","context":""
            }))
            .unwrap(),
            Request::AssistBoard {
                mode: board_assist::Mode::Diagram,
                model: None,
                effort: None,
                ..
            }
        ));
        assert!(matches!(
            serde_json::from_value::<Request>(json!({
                "action":"assist_board","run_id":id,"mode":"diagram","text":"base de datos","context":"","model":"gpt-6-luna","effort":"high"
            }))
            .unwrap(),
            Request::AssistBoard { model: Some(model), effort: Some(effort), .. }
                if model == "gpt-6-luna" && effort == "high"
        ));
        assert!(matches!(
            serde_json::from_value::<Request>(json!({"action":"cancel_board_assist","run_id":id}))
                .unwrap(),
            Request::CancelBoardAssist { .. }
        ));
        for request in [
            json!({"action":"read_openai_key"}),
            json!({"action":"remove_openai_key","path":"a.key"}),
            json!({"action":"list_board_models","endpoint":"https://example.com"}),
            json!({"action":"assist_board","run_id":id,"mode":"icon","text":"bucket","context":"","endpoint":"https://example.com"}),
            json!({"action":"assist_board","run_id":id,"mode":"icon","text":"bucket","context":"","model":null}),
            json!({"action":"assist_board","run_id":id,"mode":"icon","text":"bucket","context":"","model":17}),
            json!({"action":"assist_board","run_id":id,"mode":"icon","text":"bucket","context":"","effort":null}),
            json!({"action":"assist_board","run_id":id,"mode":"icon","text":"bucket","context":"","effort":17}),
            json!({"action":"assist_board","mode":"diagram","text":"base de datos","context":""}),
            json!({"action":"cancel_board_assist","run_id":"not-a-run-id"}),
            json!({"action":"cancel_board_assist","run_id":id,"endpoint":"https://example.com"}),
        ] {
            assert!(serde_json::from_value::<Request>(request).is_err());
        }
    }
}
