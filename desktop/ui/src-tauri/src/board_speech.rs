use reqwest::blocking::RequestBuilder;
use serde::Deserialize;
use serde_json::json;
use std::io::Read;
use std::time::Duration;

const KEY_ENDPOINT: &str = "https://api.soniox.com/v1/auth/temporary-api-key";

#[derive(Deserialize)]
struct TemporaryKey {
    api_key: String,
}

fn key_request(project_key: &str) -> Result<RequestBuilder, String> {
    Ok(reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "Could not initialize the secure connection to Soniox.")?
        .post(KEY_ENDPOINT)
        .bearer_auth(project_key)
        .timeout(Duration::from_secs(15))
        .header("Content-Type", "application/json")
        .body(
            json!({
                "usage_type": "transcribe_websocket",
                "expires_in_seconds": 60,
                "single_use": true,
                "max_session_duration_seconds": 3600
            })
            .to_string(),
        ))
}

pub(super) fn temporary_key(project_key: &str) -> Result<String, String> {
    let response = key_request(project_key)?
        .send()
        .map_err(|_| "Could not reach Soniox for board dictation.")?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let message = match status {
            401 | 403 => {
                "Check the project key and its Temporary API keys and Real-time transcription permissions."
            }
            429 => "Wait a moment and start dictation again.",
            _ => "Check your Soniox project and try again.",
        };
        return Err(format!("Soniox returned HTTP {status}. {message}"));
    }
    let mut bytes = Vec::new();
    response
        .take(8193)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the Soniox response.")?;
    if bytes.len() > 8192 {
        return Err("Soniox sent an oversized response.".into());
    }
    let key: TemporaryKey =
        serde_json::from_slice(&bytes).map_err(|_| "Soniox sent an invalid response.")?;
    if !key.api_key.starts_with("snx_temp_") || key.api_key == project_key {
        return Err("Soniox did not issue a temporary browser session key.".into());
    }
    Ok(key.api_key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_credentials_are_single_use_and_scoped_to_bounded_transcription() {
        let request = key_request("test-project-key").unwrap().build().unwrap();
        assert_eq!(request.method(), reqwest::Method::POST);
        assert_eq!(request.url().as_str(), KEY_ENDPOINT);
        assert_eq!(
            request.headers()["authorization"],
            "Bearer test-project-key"
        );
        let body = request.body().unwrap().as_bytes().unwrap();
        let options: serde_json::Value = serde_json::from_slice(body).unwrap();
        assert_eq!(
            options,
            json!({
                "usage_type": "transcribe_websocket",
                "expires_in_seconds": 60,
                "single_use": true,
                "max_session_duration_seconds": 3600
            })
        );
    }
}
