use crate::{board_models, credential::Key};
use reqwest::{Client, RequestBuilder, Response};
use serde::{Deserialize, Deserializer, Serialize, de::IgnoredAny};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::sync::OnceLock;
use std::time::Duration;

const ENDPOINT: &str = "https://api.openai.com/v1/responses";
const REQUEST_OPTIONS: &str = include_str!("../../boardAssistRequest.json");
const BUNDLED_CATALOG: &str = include_str!("../../src/boardIconCatalog.json");
const MAX_RESPONSE_BYTES: usize = 96 * 1024;
const INVALID_SUGGESTION: &str =
    "OpenAI did not return a complete, valid board suggestion. Try again.";
const INVALID_CATALOG: &str = "Could not load the board icon catalog.";

#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub(super) enum Mode {
    Icon,
    Diagram,
}

#[derive(Deserialize, Serialize)]
struct IconOption {
    provider: String,
    name: String,
    #[serde(default)]
    category: String,
    #[serde(default)]
    aliases: Vec<String>,
}

#[derive(Serialize)]
struct Candidate<'a> {
    id: &'a str,
    #[serde(flatten)]
    description: &'a IconOption,
}

fn icon_catalog() -> Result<&'static BTreeMap<String, IconOption>, String> {
    type CatalogEntry = (
        String,
        String,
        String,
        String,
        Vec<String>,
        IgnoredAny,
        IgnoredAny,
    );
    static CATALOG: OnceLock<Result<BTreeMap<String, IconOption>, serde_json::Error>> =
        OnceLock::new();
    CATALOG
        .get_or_init(|| {
            let config: Value = serde_json::from_str(REQUEST_OPTIONS)?;
            let mut icons: BTreeMap<String, IconOption> =
                serde_json::from_value(config["legacy_icons"].clone())?;
            let entries: Vec<CatalogEntry> = serde_json::from_str(BUNDLED_CATALOG)?;
            for (id, provider, name, category, aliases, _, _) in entries {
                let name = name.chars().take(100).collect();
                let category = category.chars().take(100).collect();
                let aliases = aliases
                    .iter()
                    .take(2)
                    .map(|alias| alias.chars().take(100).collect())
                    .collect();
                icons.insert(
                    id,
                    IconOption {
                        provider,
                        name,
                        category,
                        aliases,
                    },
                );
            }
            Ok(icons)
        })
        .as_ref()
        .map_err(|_| INVALID_CATALOG.into())
}

fn valid_catalog_id(id: &str) -> bool {
    fn valid_part(part: &str, first: fn(&u8) -> bool) -> bool {
        part.as_bytes().first().is_some_and(first)
            && part
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    }
    if id.len() > 128 {
        return false;
    }
    match id.split_once(':') {
        Some((provider, slug)) => {
            valid_part(provider, u8::is_ascii_lowercase)
                && valid_part(slug, u8::is_ascii_alphanumeric)
        }
        None => valid_part(id, u8::is_ascii_lowercase),
    }
}

fn icon_candidates(shortlist: &[String]) -> Result<Vec<Candidate<'_>>, String> {
    if shortlist.len() > 24 || !shortlist.iter().all(|id| valid_catalog_id(id)) {
        return Err("Invalid board icon suggestions.".into());
    }
    let catalog = icon_catalog()?;
    let generic = catalog
        .iter()
        .filter(|(_, icon)| icon.provider == "generic")
        .map(|(id, _)| id.as_str());
    let mut seen = HashSet::new();
    shortlist
        .iter()
        .map(String::as_str)
        .chain(generic)
        .filter(|id| seen.insert(*id))
        .map(|id| {
            catalog
                .get(id)
                .map(|description| Candidate { id, description })
                .ok_or_else(|| "Invalid board icon suggestions.".into())
        })
        .collect()
}

fn required_icon<'de, D: Deserializer<'de>>(value: D) -> Result<Option<String>, D::Error> {
    Option::deserialize(value)
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Plan {
    #[serde(deserialize_with = "required_icon")]
    icon: Option<String>,
    nodes: Vec<Node>,
    edges: Vec<Edge>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    groups: Vec<Group>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    clarification: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Node {
    label: String,
    #[serde(deserialize_with = "required_icon")]
    icon: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Edge {
    from: String,
    to: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Group {
    label: String,
    members: Vec<String>,
}

fn valid_input(text: &str, context: &str) -> bool {
    !text.trim().is_empty() && text.chars().count() <= 600 && context.chars().count() <= 1800
}

fn valid_label(label: &str) -> bool {
    !label.is_empty()
        && label == label.trim()
        && label.chars().count() <= 60
        && !label.chars().any(char::is_control)
}

fn valid_group(group: &Group) -> bool {
    valid_label(&group.label)
        && (1..=8).contains(&group.members.len())
        && group.members.iter().all(|member| valid_label(member))
}

fn valid_mode(plan: &Plan, mode: Mode) -> bool {
    let empty = plan.nodes.is_empty() && plan.edges.is_empty() && plan.groups.is_empty();
    match mode {
        Mode::Icon => empty && plan.clarification.is_none(),
        Mode::Diagram => {
            plan.icon.is_none()
                && plan
                    .clarification
                    .as_deref()
                    .is_none_or(|question| empty && valid_label(question))
        }
    }
}

fn valid_plan(plan: &Plan, mode: Mode, icons: &[Candidate<'_>]) -> bool {
    let valid_icon =
        |icon: Option<&str>| icon.is_none_or(|id| icons.iter().any(|entry| entry.id == id));
    valid_mode(plan, mode)
        && valid_icon(plan.icon.as_deref())
        && plan.nodes.len() <= 6
        && plan
            .nodes
            .iter()
            .all(|node| valid_label(&node.label) && valid_icon(node.icon.as_deref()))
        && plan.edges.len() <= 8
        && plan
            .edges
            .iter()
            .all(|edge| valid_label(&edge.from) && valid_label(&edge.to))
        && plan.groups.len() <= 4
        && plan.groups.iter().all(valid_group)
}

fn text_output(response: &Value) -> Option<&str> {
    if response["status"] != "completed" {
        return None;
    }
    let message = response["output"]
        .as_array()?
        .iter()
        .find(|item| item["type"] == "message" && item["role"] == "assistant")?;
    message["content"]
        .as_array()?
        .iter()
        .find(|item| item["type"] == "output_text")?["text"]
        .as_str()
}

fn decode_plan(response: Value, mode: Mode, icons: &[Candidate<'_>]) -> Result<Plan, String> {
    let plan: Plan = text_output(&response)
        .and_then(|text| serde_json::from_str(text).ok())
        .ok_or(INVALID_SUGGESTION)?;
    if !valid_plan(&plan, mode, icons) {
        return Err(INVALID_SUGGESTION.into());
    }
    Ok(plan)
}

fn client() -> Result<&'static Client, String> {
    static CLIENT: OnceLock<Result<Client, reqwest::Error>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .connect_timeout(Duration::from_secs(10))
                .build()
        })
        .as_ref()
        .map_err(|_| "Could not initialize a secure connection to OpenAI.".into())
}

fn board_request(
    key: &str,
    selection: board_models::Selection<'_>,
    mode: Mode,
    text: &str,
    context: &str,
    icons: &[Candidate<'_>],
) -> Result<RequestBuilder, String> {
    let mut options: Value = serde_json::from_str(REQUEST_OPTIONS)
        .map_err(|_| "Could not load the board assistance configuration.")?;
    if let Some(config) = options.as_object_mut() {
        config.remove("legacy_icons");
    }
    options["model"] = json!(selection.model);
    options["reasoning"] = json!({ "effort": selection.effort });
    options["max_output_tokens"] = json!(selection.limits.max_output_tokens);
    let allowed = icons
        .iter()
        .map(|icon| json!(icon.id))
        .chain([Value::Null])
        .collect();
    options["text"]["format"]["schema"]["$defs"]["icon"]["enum"] = Value::Array(allowed);
    options["input"] = Value::String(
        json!({ "mode": mode, "text": text, "context": context, "icons": icons }).to_string(),
    );
    Ok(client()?
        .post(ENDPOINT)
        .bearer_auth(key)
        .header("Content-Type", "application/json")
        .timeout(Duration::from_secs(selection.limits.timeout_seconds))
        .body(options.to_string()))
}

async fn read_response(mut response: Response) -> Result<Value, String> {
    if !response.status().is_success() {
        let message = match response.status().as_u16() {
            401 | 403 => "Check the OpenAI API key and its project permissions.",
            404 => "The selected Whiteboard model is not available to this OpenAI project.",
            429 => "Check your OpenAI project quota or try again in a moment.",
            _ => "OpenAI could not process the board request.",
        };
        return Err(message.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| INVALID_SUGGESTION)? {
        if chunk.len() > MAX_RESPONSE_BYTES - bytes.len() {
            return Err(INVALID_SUGGESTION.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| INVALID_SUGGESTION.into())
}

pub(super) async fn help(
    model: Option<&str>,
    effort: Option<&str>,
    mode: Mode,
    text: &str,
    context: &str,
    shortlist: &[String],
) -> Result<Plan, String> {
    if !valid_input(text, context) {
        return Err("The board request is empty or too long.".into());
    }
    let selection = board_models::resolve(model, effort)?;
    let icons = icon_candidates(shortlist)?;
    let key = Key::OpenAi.read()?;
    let response = board_request(&key, selection, mode, text, context, &icons)?
        .send()
        .await
        .map_err(|_| "Could not reach OpenAI. Try again.")?;
    decode_plan(read_response(response).await?, mode, &icons)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_drops_the_in_flight_http_response() {
        use crate::board_runs::{BoardRuns, RunId};
        use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
        use std::net::TcpListener;
        use std::sync::{Arc, mpsc};

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let ready_timeout = Duration::from_secs(5);
        let server = std::thread::spawn(move || {
            let (mut connection, _) = listener.accept().unwrap();
            connection.set_read_timeout(Some(ready_timeout)).unwrap();
            let mut request = BufReader::new(&mut connection);
            loop {
                let mut line = String::new();
                assert_ne!(request.read_line(&mut line).unwrap(), 0);
                if line == "\r\n" {
                    break;
                }
            }
            connection
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 20\r\n\r\n{")
                .unwrap();
            assert!(match connection.read(&mut [0]) {
                Ok(0) => true,
                Err(error) => error.kind() == ErrorKind::ConnectionReset,
                _ => false,
            });
        });

        let runs = Arc::new(BoardRuns::default());
        let worker = runs.clone();
        let id = RunId::try_from("c0ffee00-0000-4000-8000-000000000001".to_owned()).unwrap();
        let (reading, ready) = mpsc::channel();
        let task = tauri::async_runtime::spawn(async move {
            worker
                .run(id, async move {
                    let response = Client::builder()
                        .no_proxy()
                        .http1_only()
                        .timeout(Duration::from_secs(20))
                        .build()
                        .unwrap()
                        .get(url)
                        .send()
                        .await
                        .unwrap();
                    reading.send(()).unwrap();
                    read_response(response).await
                })
                .await
        });
        ready.recv_timeout(ready_timeout).unwrap();
        runs.cancel(id);
        let result = tauri::async_runtime::block_on(task).unwrap();
        assert_eq!(result.unwrap_err(), "The Whiteboard request was canceled.");
        server.join().unwrap();
    }

    #[test]
    fn request_uses_local_allowlist_schema_and_no_response_storage() {
        let key = "sk-fixture-project";
        let shortlist = ["aws:amazon-simple-queue-service".to_owned()];
        let icons = icon_candidates(&shortlist).unwrap();
        let request = board_request(
            key,
            board_models::resolve(Some("gpt-5-mini-2025-08-07"), Some("medium")).unwrap(),
            Mode::Icon,
            "cola administrada de Amazon",
            "",
            &icons,
        )
        .unwrap()
        .build()
        .unwrap();
        assert_eq!(request.url().as_str(), ENDPOINT);
        assert_eq!(request.headers()["authorization"], format!("Bearer {key}"));
        let body = request.body().unwrap().as_bytes().unwrap();
        let options: Value = serde_json::from_slice(body).unwrap();
        assert_eq!(options["model"], "gpt-5-mini-2025-08-07");
        assert_eq!(options["reasoning"]["effort"], "medium");
        assert_eq!(options["max_output_tokens"], 4096);
        assert_eq!(request.timeout(), Some(&Duration::from_secs(30)));
        assert_eq!(options["store"], false);
        assert_eq!(options["text"]["format"]["strict"], true);
        assert!(options.get("tools").is_none());
        let input: Value = serde_json::from_str(options["input"].as_str().unwrap()).unwrap();
        assert_eq!(input["mode"], "icon");
        assert_eq!(input["text"], "cola administrada de Amazon");
        assert_eq!(input["context"], "");
        assert_eq!(input["icons"][0]["id"], shortlist[0]);
        assert_eq!(input["icons"][0]["provider"], "aws");
        let allowed = options["text"]["format"]["schema"]["$defs"]["icon"]["enum"]
            .as_array()
            .unwrap();
        assert!(allowed.contains(&json!(shortlist[0])));
        assert!(!allowed.contains(&json!("oci:object-storage")));
        assert!(!String::from_utf8_lossy(body).contains(key));
    }

    #[test]
    fn omitted_selection_uses_bundled_defaults_and_unknown_models_fail_locally() {
        let selection = board_models::resolve(None, None).unwrap();
        assert_eq!(selection.model, "gpt-5-mini");
        assert_eq!(selection.effort, "low");
        assert_eq!(selection.limits.max_output_tokens, 1400);
        assert_eq!(selection.limits.timeout_seconds, 18);
        for invalid in ["", "gpt-unlisted", " gpt-6-luna "] {
            assert_eq!(
                tauri::async_runtime::block_on(help(
                    Some(invalid),
                    None,
                    Mode::Diagram,
                    "base de datos",
                    "",
                    &[]
                ))
                .err()
                .as_deref(),
                Some(board_models::INVALID_MODEL)
            );
        }
    }

    #[test]
    fn incompatible_reasoning_effort_fails_before_reading_the_key() {
        for (model, effort) in [
            ("gpt-5-mini", "unknown"),
            ("gpt-5-mini", "max"),
            ("gpt-5-mini-2025-08-07", "max"),
        ] {
            assert_eq!(
                tauri::async_runtime::block_on(help(
                    Some(model),
                    Some(effort),
                    Mode::Diagram,
                    "base de datos",
                    "",
                    &[]
                ))
                .err()
                .as_deref(),
                Some(board_models::INVALID_EFFORT)
            );
        }
    }

    fn response(plan: Value) -> Value {
        json!({ "status": "completed", "output": [
            {"type": "reasoning"},
            {"type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": plan.to_string() }]}
        ] })
    }

    #[test]
    fn clarification_is_only_valid_in_an_empty_diagram_plan() {
        let icons = icon_candidates(&[]).unwrap();
        let mut question = json!({"icon":null,"nodes":[],"edges":[],
            "clarification":"Which function should receive the file?"});
        assert!(decode_plan(response(question.clone()), Mode::Diagram, &icons).is_ok());
        assert!(decode_plan(response(question.clone()), Mode::Icon, &icons).is_err());
        question["edges"] = json!([{"from":"A","to":"B"}]);
        assert!(decode_plan(response(question), Mode::Diagram, &icons).is_err());
    }

    #[test]
    fn boundaries_are_validated_separately_from_nodes_and_edges() {
        let shortlist = ["oci:data-lakehouse".to_owned()];
        let icons = icon_candidates(&shortlist).unwrap();
        let chicago = json!({
            "icon": null,
            "nodes": [{"label": "Autonomous AI Lakehouse", "icon": "oci:data-lakehouse"}],
            "edges": [],
            "groups": [{"label": "Región de Chicago", "members": ["AIDP", "Autonomous AI Lakehouse"]}]
        });
        let decoded = decode_plan(response(chicago.clone()), Mode::Diagram, &icons).unwrap();
        assert_eq!(serde_json::to_value(decoded).unwrap(), chicago);
        let mut grouping_only = chicago.clone();
        grouping_only["nodes"] = json!([]);
        assert!(decode_plan(response(grouping_only.clone()), Mode::Icon, &icons).is_err());
        grouping_only["groups"][0]["members"] = json!([]);
        assert!(decode_plan(response(grouping_only), Mode::Diagram, &icons).is_err());
    }

    #[test]
    fn only_validated_catalog_and_diagram_actions_leave_backend() {
        let shortlist = ["aws:amazon-simple-queue-service".to_owned()];
        let icons = icon_candidates(&shortlist).unwrap();
        let good = json!({ "icon": null, "nodes": [{ "label": "Mensajes", "icon": null }],
            "edges": [{ "from": "API", "to": "Mensajes" }] });
        assert_eq!(
            serde_json::to_value(
                decode_plan(response(good.clone()), Mode::Diagram, &icons).unwrap()
            )
            .unwrap(),
            good
        );
        assert!(decode_plan(response(good), Mode::Icon, &icons).is_err());
        assert!(icon_candidates(&["aws:made-up-service".into()]).is_err());
        assert!(
            decode_plan(
                response(json!({"icon":"oci:object-storage","nodes":[],"edges":[]})),
                Mode::Icon,
                &icons
            )
            .is_err()
        );
        for unsafe_plan in [
            json!({"icon":"script","nodes":[],"edges":[]}),
            json!({"icon":null,"nodes":[{"label":"Legal"}],"edges":[]}),
            json!({"icon":null,"nodes":[{"label":"\nControl","icon":null}],"edges":[]}),
            json!({"icon":null,"nodes":[],"edges":[],"url":"https://example.com"}),
        ] {
            assert!(decode_plan(response(unsafe_plan), Mode::Diagram, &icons).is_err());
        }
        assert!(!valid_input(" ", ""));
        assert!(!valid_input(&"a".repeat(601), ""));
        assert!(!valid_input("nube", &"a".repeat(1801)));
    }
}
