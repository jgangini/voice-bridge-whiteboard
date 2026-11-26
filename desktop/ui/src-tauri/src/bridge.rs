use crate::board_runs::{BoardRuns, RunId};
use crate::host::{Project, Selection};
use crate::languages::Languages;
use crate::model::{VoiceEntry, project_languages, to_value};
use crate::session::{AudioWorker, Operation};
use crate::voices::{self, Balance};
use crate::zoom_setup::Setup;
use crate::{billing_key, board_assist, board_models, openai_key};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::mpsc;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum Request {
    Settings,
    Devices,
    Voices,
    Balance,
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
    SaveBalanceKey {
        value: String,
    },
    SaveVoice {
        id: Option<String>,
    },
    SaveLanguages {
        languages: Languages,
    },
    StartPreview {
        selection: Selection,
    },
    StartZoom {
        setup: Setup,
    },
    StopAudio,
    AudioStatus,
    ChooseAudio {},
    StartRecording {
        input: Option<String>,
    },
    FinishRecording,
    CancelRecording,
    CloneVoice {
        name: String,
    },
}

pub(super) struct Bridge {
    project: Result<Project, String>,
    audio: AudioWorker,
    board_runs: BoardRuns,
}

impl Bridge {
    pub(super) fn new(project: Result<Project, String>) -> Self {
        Self {
            audio: AudioWorker::new(project.clone()),
            project,
            board_runs: BoardRuns::default(),
        }
    }

    fn handle(&self, app: &AppHandle, request: Request) -> Result<Value, String> {
        let project = self.project.as_ref().map_err(Clone::clone)?;
        match request {
            Request::Settings => to_value(settings(project)?),
            Request::Devices => to_value(project.devices()?),
            Request::Voices => {
                let mut voices = voices::list(&project.read_key()?)?;
                voices.sort_by_cached_key(|voice| voice.name.to_lowercase());
                to_value(voices.into_iter().map(VoiceEntry::from).collect::<Vec<_>>())
            }
            Request::Balance => to_value(balance(&billing_key::read()?)?),
            Request::BoardSpeechKey {} => {
                let key = project.read_key().map_err(|_| {
                    "Save a valid Soniox project key in Settings before starting board dictation."
                })?;
                to_value(crate::board_speech::temporary_key(&key)?)
            }
            Request::OpenaiKey {} => to_value(openai_key::saved_label()?),
            Request::ListBoardModels {} => to_value(board_models::list()?),
            Request::SaveOpenaiKey { value } => {
                openai_key::store(&value)?;
                Ok(Value::Bool(true))
            }
            Request::RemoveOpenaiKey {} => {
                openai_key::remove()?;
                Ok(Value::Bool(false))
            }
            Request::AssistBoard { .. } | Request::CancelBoardAssist { .. } => {
                unreachable!("board requests use the async runtime")
            }
            Request::SaveProjectKey { value } => {
                project.store_key(value.trim())?;
                to_value(project_key_label(project)?)
            }
            Request::RemoveProjectKey {} => {
                project.remove_key()?;
                Ok(Value::Null)
            }
            Request::SaveBalanceKey { value } => {
                let value = value.trim();
                let updated = balance(value)?;
                project.store_billing_key(value)?;
                to_value(updated)
            }
            Request::SaveVoice { id } => {
                project.store_voice(id.as_deref())?;
                Ok(Value::Null)
            }
            Request::SaveLanguages { languages } => {
                project.store_languages(&languages)?;
                Ok(Value::Null)
            }
            Request::StartPreview { selection } => {
                self.audio.request(Operation::StartPreview(selection))
            }
            Request::StartZoom { setup } => self.audio.request(Operation::StartZoom(setup)),
            Request::StopAudio => self.audio.request(Operation::StopAudio),
            Request::AudioStatus => self.audio.request(Operation::AudioStatus),
            Request::ChooseAudio {} => {
                let (send, receive) = mpsc::channel();
                app.run_on_main_thread(move || {
                    let _ = send.send(voices::pick_recording());
                })
                .map_err(|_| "Could not open the audio picker.")?;
                match receive.recv().map_err(|_| "The audio picker closed.")?? {
                    Some(path) => self.audio.request(Operation::ChooseAudio(path)),
                    None => Ok(Value::Null),
                }
            }
            Request::StartRecording { input } => {
                self.audio.request(Operation::StartRecording(input))
            }
            Request::FinishRecording => self.audio.request(Operation::FinishRecording),
            Request::CancelRecording => self.audio.request(Operation::CancelRecording),
            Request::CloneVoice { name } => self.audio.clone_voice(project, &name),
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
            let bridge = app.state::<Bridge>();
            bridge.project.as_ref().map_err(Clone::clone)?;
            bridge
                .board_runs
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
            app.state::<Bridge>().board_runs.cancel(run_id);
            Ok(Value::Null)
        }
        request => tauri::async_runtime::spawn_blocking(move || {
            app.state::<Bridge>().handle(&app, request)
        })
        .await
        .map_err(|_| "A Voice Bridge task was interrupted.".to_owned())?,
    }
}

#[tauri::command]
pub(super) async fn preview_voice_sample(app: AppHandle) -> Result<Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Bridge>()
            .audio
            .recorded_sample()
            .map(Response::new)
    })
    .await
    .map_err(|_| "The recorded sample could not be loaded.".to_owned())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    project_key: Option<String>,
    balance_key: bool,
    outgoing_voice: Option<String>,
    languages: Languages,
    preview: Selection,
    zoom: Setup,
}

fn settings(project: &Project) -> Result<Settings, String> {
    let preview = project.saved_preview();
    let installed = project.is_installed();
    let zoom = Setup::load(installed)?.unwrap_or_else(|| {
        let mut setup = Setup::default();
        if installed && let Ok(devices) = project.devices() {
            setup.outgoing = crate::zoom_setup::playback_cables(&devices)
                .next()
                .map(|cable| cable.name.clone())
                .unwrap_or_default();
            setup.choose_incoming(&devices);
        }
        setup
    });
    Ok(Settings {
        project_key: project_key_label(project)?,
        balance_key: billing_key::present(),
        outgoing_voice: project.saved_voice()?,
        languages: project_languages(project)?,
        preview,
        zoom,
    })
}

fn project_key_label(project: &Project) -> Result<Option<String>, String> {
    project
        .saved_key_label()
        .map_err(|_| "Could not read the masked project API key.".into())
}

#[derive(Serialize)]
struct VoiceBalance {
    available: f64,
    used: f64,
    invoiced: bool,
    exhausted: bool,
}

fn balance(key: &str) -> Result<VoiceBalance, String> {
    let Balance {
        available,
        used,
        invoiced,
        exhausted,
    } = voices::balance(key)?;
    Ok(VoiceBalance {
        available,
        used,
        invoiced,
        exhausted,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn ipc_does_not_accept_paths_for_voice_samples() {
        assert!(matches!(
            serde_json::from_value::<Request>(json!({ "action": "choose_audio" })).unwrap(),
            Request::ChooseAudio {}
        ));
        for action in ["choose_audio", "clone_voice"] {
            assert!(
                serde_json::from_value::<Request>(json!({
                    "action": action, "name": "test", "path": "secret.txt"
                }))
                .is_err()
            );
        }
        assert!(serde_json::from_value::<Request>(json!({ "action": "read_key" })).is_err());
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
