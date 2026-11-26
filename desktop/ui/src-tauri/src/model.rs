use crate::host::Project;
use crate::languages::Languages;
use crate::voices::Voice;
use serde::Serialize;
use serde_json::Value;

pub(super) fn project_languages(project: &Project) -> Result<Languages, String> {
    Ok(project
        .saved_languages()?
        .or_else(|| project.engine_language_defaults())
        .unwrap_or_default())
}

#[derive(Serialize)]
pub(super) struct VoiceEntry {
    id: String,
    name: String,
    status: String,
    ready: bool,
}

impl From<Voice> for VoiceEntry {
    fn from(voice: Voice) -> Self {
        let status = voice.status().to_owned();
        let ready = voice.is_ready();
        Self {
            id: voice.id,
            name: voice.name,
            status,
            ready,
        }
    }
}

pub(super) fn to_value(value: impl Serialize) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|_| "Could not send the desktop response.".into())
}
