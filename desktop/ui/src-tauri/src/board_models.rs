use crate::credential::Key;
use reqwest::blocking::{Client, RequestBuilder};
use serde::{Deserialize, Deserializer};
use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;
use std::sync::OnceLock;
use std::time::Duration;

const OPTIONS: &str = include_str!("../../boardAssistModels.json");
const ENDPOINT: &str = "https://api.openai.com/v1/models";
const MAX_RESPONSE_BYTES: u64 = 512 * 1024;
const INVALID_RESPONSE: &str = "OpenAI did not return a valid model list. Try again.";
pub(super) const INVALID_MODEL: &str = "Select a supported Whiteboard model.";
pub(super) const INVALID_EFFORT: &str =
    "Select a reasoning effort supported by the Whiteboard model.";

#[derive(Deserialize)]
struct Catalog {
    default: String,
    #[serde(rename = "defaultEffort")]
    default_effort: String,
    #[serde(rename = "effortLimits")]
    effort_limits: BTreeMap<String, EffortLimits>,
    models: BTreeMap<String, Model>,
}

#[derive(Deserialize)]
struct Model {
    efforts: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EffortLimits {
    pub(super) max_output_tokens: u32,
    pub(super) timeout_seconds: u64,
}

impl Catalog {
    fn model(&self, id: &str) -> Option<&Model> {
        self.models
            .get(id)
            .or_else(|| self.models.get(snapshot_base(id)?))
    }
}

fn snapshot_base(id: &str) -> Option<&str> {
    let (base, suffix) = id.split_at_checked(id.len().checked_sub(11)?)?;
    let date = suffix.strip_prefix('-')?;
    date.bytes()
        .enumerate()
        .all(|(index, byte)| match index {
            4 | 7 => byte == b'-',
            _ => byte.is_ascii_digit(),
        })
        .then_some(base)
}

fn catalog() -> Result<&'static Catalog, String> {
    static CATALOG: OnceLock<Result<Catalog, serde_json::Error>> = OnceLock::new();
    CATALOG
        .get_or_init(|| serde_json::from_str(OPTIONS))
        .as_ref()
        .map_err(|_| "Could not load the Whiteboard model list.".into())
}

pub(super) struct Selection<'a> {
    pub(super) model: &'a str,
    pub(super) effort: &'a str,
    pub(super) limits: &'static EffortLimits,
}

pub(super) fn resolve<'a>(
    requested_model: Option<&'a str>,
    requested_effort: Option<&'a str>,
) -> Result<Selection<'a>, String> {
    let catalog = catalog()?;
    let model = requested_model.unwrap_or(&catalog.default);
    let supported = catalog.model(model).ok_or(INVALID_MODEL)?;
    let effort = requested_effort.unwrap_or(&catalog.default_effort);
    if !supported.efforts.iter().any(|value| value == effort) {
        return Err(INVALID_EFFORT.into());
    }
    let limits = catalog
        .effort_limits
        .get(effort)
        .ok_or("Could not load the Whiteboard reasoning configuration.")?;
    Ok(Selection {
        model,
        effort,
        limits,
    })
}

pub(super) fn deserialize_selection<'de, D: Deserializer<'de>>(
    value: D,
) -> Result<Option<String>, D::Error> {
    String::deserialize(value).map(Some)
}

#[derive(Deserialize)]
struct ProjectModels {
    data: Vec<ProjectModel>,
}

#[derive(Deserialize)]
struct ProjectModel {
    id: String,
}

fn decode_models(response: impl Read) -> Result<Vec<String>, String> {
    let mut bytes = Vec::new();
    response
        .take(MAX_RESPONSE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| INVALID_RESPONSE)?;
    if bytes.len() as u64 > MAX_RESPONSE_BYTES {
        return Err(INVALID_RESPONSE.into());
    }
    let response: ProjectModels = serde_json::from_slice(&bytes).map_err(|_| INVALID_RESPONSE)?;
    let catalog = catalog()?;
    let models: BTreeSet<_> = response
        .data
        .into_iter()
        .map(|model| model.id)
        .filter(|id| catalog.model(id).is_some())
        .collect();
    Ok(models.into_iter().collect())
}

fn list_request(key: &str) -> Result<RequestBuilder, String> {
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(18))
        .build()
        .map_err(|_| "Could not initialize a secure connection to OpenAI.")?;
    Ok(client.get(ENDPOINT).bearer_auth(key))
}

pub(super) fn list() -> Result<Vec<String>, String> {
    let response = list_request(&Key::OpenAi.read()?)?
        .send()
        .map_err(|_| "Could not reach OpenAI. Try again.")?;
    match response.status().as_u16() {
        200..=299 => decode_models(response),
        401 | 403 => Err("Check the OpenAI API key and its project permissions.".into()),
        429 => Err("Check your OpenAI project quota or try again in a moment.".into()),
        _ => Err("OpenAI could not list the project's models. Try again.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_listing_uses_the_fixed_authenticated_endpoint() {
        let request = list_request("sk-fixture-project").unwrap().build().unwrap();
        assert_eq!(request.method(), reqwest::Method::GET);
        assert_eq!(request.url().as_str(), ENDPOINT);
        assert_eq!(
            request.headers()["authorization"],
            "Bearer sk-fixture-project"
        );
        assert!(request.body().is_none());
    }

    #[test]
    fn project_listing_filters_and_deduplicates_with_the_request_model_rules() {
        let payload = br#"{"object":"list","data":[
            {"id":"gpt-5-mini-2025-08-07","object":"model"},
            {"id":"gpt-5-mini"}, {"id":"gpt-5-mini"}, {"id":"gpt-6.2-sol"},
            {"id":"gpt-5-mini-fine-tuned"}, {"id":"gpt-5-mini-2025-8-07"},
            {"id":"unknown-2025-08-07"}, {"id":"gpt-5-mini-extra-2025-08-07"},
            {"id":"text-embedding-3-small"}, {"id":"gpt-6-luna\u00e9-2025-08-07"}
        ]}"#;
        let ids = decode_models(&payload[..]).unwrap();
        assert_eq!(ids, ["gpt-5-mini", "gpt-5-mini-2025-08-07", "gpt-6.2-sol"]);
        assert!(
            ids.iter()
                .all(|id| resolve(Some(id), None).unwrap().model == id)
        );
        assert!(resolve(Some("gpt-5-mini-extra-2025-08-07"), None).is_err());
    }

    #[test]
    fn project_listing_rejects_malformed_and_oversized_responses() {
        assert!(decode_models(br#"{}"#.as_slice()).is_err());
        assert!(decode_models(br#"{"data":[{"id":1}]}"#.as_slice()).is_err());
        let oversized = std::io::repeat(b' ').take(MAX_RESPONSE_BYTES + 1);
        assert!(decode_models(oversized).is_err());
    }
}
