use reqwest::blocking::{Client, RequestBuilder, Response, multipart};
use serde::{Deserialize, de::DeserializeOwned};
use std::ffi::OsString;
use std::fs::File;
use std::io::Read;
use std::os::windows::ffi::OsStringExt;
use std::path::{Path, PathBuf};
use std::time::Duration;
use windows_sys::Win32::UI::Controls::Dialogs::{
    CommDlgExtendedError, GetOpenFileNameW, OFN_DONTADDTORECENT, OFN_EXPLORER, OFN_FILEMUSTEXIST,
    OFN_NOCHANGEDIR, OFN_PATHMUSTEXIST, OPENFILENAMEW,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetActiveWindow;

const ENDPOINT: &str = "https://api.soniox.com/v1/voices";
const BALANCE_ENDPOINT: &str = "https://api.soniox.com/v1/organization/balance";
const MODEL: &str = "tts-rt-v2";
const MAX_UPLOAD: u64 = 35_000_000;
const MAX_RESPONSE: u64 = 1024 * 1024;

#[derive(Clone, Debug, Deserialize)]
pub struct Voice {
    pub id: String,
    pub name: String,
    models: Vec<Model>,
}

#[derive(Clone, Debug, Deserialize)]
struct Model {
    model: String,
    status: String,
}

impl Voice {
    pub fn status(&self) -> &str {
        match self
            .models
            .iter()
            .find(|m| m.model == MODEL)
            .map(|m| m.status.as_str())
        {
            Some("ready") => "ready",
            Some("processing") => "processing",
            Some("not_computed") | None => "not_computed",
            _ => "error",
        }
    }

    pub fn is_ready(&self) -> bool {
        self.status() == "ready"
    }
}

pub(crate) fn client() -> Result<Client, String> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|_| "Could not initialize the secure connection to Soniox.".into())
}

fn response<T: DeserializeOwned>(request: RequestBuilder) -> Result<T, String> {
    let res = request.send().map_err(|_| {
        "Could not reach Soniox. Refresh the voice list before retrying an upload.".to_owned()
    })?;
    if !res.status().is_success() {
        return Err(voice_http_error(res.status().as_u16()));
    }
    read_json(res)
}

fn voice_http_error(status: u16) -> String {
    let message = match status {
        400 => "Check the voice name and recording.",
        401 | 403 => "Check the API key and its project permissions.",
        402 => "Check the organization balance and project budget.",
        409 => "Choose a unique name for this voice.",
        413 => "Choose a recording of up to 35 MB.",
        429 => "Check the project's voice limits and try again later.",
        _ => "Refresh the voice list and try again.",
    };
    format!("Soniox returned HTTP {status}. {message}")
}

pub(crate) fn read_json<T: DeserializeOwned>(res: Response) -> Result<T, String> {
    let mut data = Vec::new();
    res.take(MAX_RESPONSE + 1)
        .read_to_end(&mut data)
        .map_err(|_| "Could not read the Soniox response.".to_owned())?;
    if data.len() as u64 > MAX_RESPONSE {
        return Err("Soniox sent an oversized response.".into());
    }
    serde_json::from_slice(&data).map_err(|_| "Soniox sent an invalid response.".into())
}

#[derive(Clone, Debug, Deserialize)]
pub struct Balance {
    #[serde(rename = "available_balance_usd", deserialize_with = "usd")]
    pub available: f64,
    #[serde(rename = "used_balance_usd", deserialize_with = "usd")]
    pub used: f64,
    #[serde(rename = "invoice_billing_enabled")]
    pub invoiced: bool,
    #[serde(rename = "balance_exhausted")]
    pub exhausted: bool,
}

fn usd<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<f64, D::Error> {
    let amount = String::deserialize(deserializer)?;
    amount
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite() && *n >= 0.0)
        .ok_or_else(|| serde::de::Error::custom("invalid USD amount"))
}

pub fn balance(key: &str) -> Result<Balance, String> {
    balance_at(BALANCE_ENDPOINT, key)
}

fn balance_at(url: &str, key: &str) -> Result<Balance, String> {
    let res = client()?
        .get(url)
        .bearer_auth(key)
        .timeout(Duration::from_secs(15))
        .send()
        .map_err(|_| "Could not reach Soniox to check the balance.".to_owned())?;
    if !res.status().is_success() {
        let status = res.status().as_u16();
        let message = match status {
            401 | 403 => "Use an organization API key with Balance permission.",
            429 => "Try refreshing the balance later.",
            _ => "Could not retrieve the organization balance.",
        };
        return Err(format!("Soniox returned HTTP {status}. {message}"));
    }
    read_json(res)
}

#[derive(Deserialize)]
struct Page {
    voices: Vec<Voice>,
    next_page_cursor: Option<String>,
}

pub fn list(key: &str) -> Result<Vec<Voice>, String> {
    list_at(ENDPOINT, key)
}

fn list_at(url: &str, key: &str) -> Result<Vec<Voice>, String> {
    let client = client()?;
    let mut cursor = None;
    let mut voices = Vec::new();
    for _ in 0..32 {
        let mut request = client.get(url).bearer_auth(key);
        if let Some(cursor) = &cursor {
            request = request.query(&[("cursor", cursor)]);
        }
        let page: Page = response(request)?;
        voices.extend(page.voices);
        match page.next_page_cursor {
            None => return Ok(voices),
            Some(next) if !next.is_empty() && cursor.as_ref() != Some(&next) => cursor = Some(next),
            _ => return Err("Soniox sent an invalid voice list cursor.".into()),
        }
    }
    Err("The Soniox voice list exceeded the page limit.".into())
}

pub fn create(key: &str, name: &str, path: &Path) -> Result<Voice, String> {
    create_at(ENDPOINT, key, name, path)
}

fn create_at(url: &str, key: &str, name: &str, path: &Path) -> Result<Voice, String> {
    let name = name.trim();
    if !(1..=128).contains(&name.chars().count()) || name.chars().any(char::is_control) {
        return Err("Enter a voice name of 1 to 128 characters.".into());
    }
    let file = File::open(path).map_err(|_| "Could not open the selected recording.")?;
    let metadata = file
        .metadata()
        .map_err(|_| "Could not inspect the selected recording.")?;
    if !metadata.is_file() || !(1..=MAX_UPLOAD).contains(&metadata.len()) {
        return Err("Choose a nonempty audio recording of up to 35 MB.".into());
    }
    let filename = path
        .file_name()
        .ok_or("Choose an audio recording.")?
        .to_string_lossy();
    let file = multipart::Part::reader_with_length(file.take(metadata.len()), metadata.len())
        .file_name(filename.into_owned())
        .mime_str("application/octet-stream")
        .expect("valid MIME type");
    let form = multipart::Form::new()
        .text("name", name.to_owned())
        .part("file", file);
    response(client()?.post(url).bearer_auth(key).multipart(form))
}

pub fn pick_recording() -> Result<Option<PathBuf>, String> {
    let filter: Vec<u16> = "Audio recordings\0*.wav;*.mp3;*.m4a;*.flac;*.ogg;*.opus;*.aac;*.aiff;*.webm\0All files\0*.*\0\0"
        .encode_utf16().collect();
    let title: Vec<u16> = "Choose a voice recording\0".encode_utf16().collect();
    let mut path = vec![0u16; 32_768];
    let mut dialog = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: unsafe { GetActiveWindow() },
        lpstrFilter: filter.as_ptr(),
        nFilterIndex: 1,
        lpstrFile: path.as_mut_ptr(),
        nMaxFile: path.len() as u32,
        lpstrTitle: title.as_ptr(),
        Flags: OFN_EXPLORER
            | OFN_FILEMUSTEXIST
            | OFN_PATHMUSTEXIST
            | OFN_NOCHANGEDIR
            | OFN_DONTADDTORECENT,
        ..Default::default()
    };
    // The native call borrows the UTF-16 strings and the writable path buffer until it returns.
    if unsafe { GetOpenFileNameW(&mut dialog) } == 0 {
        return if unsafe { CommDlgExtendedError() } == 0 {
            Ok(None)
        } else {
            Err("Could not open the Windows file picker.".into())
        };
    }
    let end = path
        .iter()
        .position(|&c| c == 0)
        .ok_or("Invalid recording path.")?;
    Ok(Some(PathBuf::from(OsString::from_wide(&path[..end]))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::thread::{self, JoinHandle};

    struct Request {
        line: String,
        headers: String,
        body: Vec<u8>,
    }

    fn mock(responses: Vec<(&'static str, String)>) -> (String, JoinHandle<Vec<Request>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/voices", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            let mut seen = Vec::new();
            for (status, response) in responses {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut reader = BufReader::new(&socket);
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let mut headers = String::new();
                let mut size = 0;
                loop {
                    let mut header = String::new();
                    assert!(reader.read_line(&mut header).unwrap() > 0);
                    if header == "\r\n" {
                        break;
                    }
                    if let Some((name, value)) = header.split_once(':')
                        && name.eq_ignore_ascii_case("content-length")
                    {
                        size = value.trim().parse().unwrap();
                    }
                    headers.push_str(&header.to_ascii_lowercase());
                }
                let mut body = vec![0; size];
                reader.read_exact(&mut body).unwrap();
                seen.push(Request {
                    line,
                    headers,
                    body,
                });
                write!(socket, "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{response}", response.len()).unwrap();
            }
            seen
        });
        (url, server)
    }

    fn voice(id: &str, models: &[(&str, &str)]) -> serde_json::Value {
        let models: Vec<_> = models
            .iter()
            .map(|(model, status)| json!({"model":model,"status":status}))
            .collect();
        json!({"id": id, "name": "Test voice", "models": models})
    }

    #[test]
    fn balance_reads_prepaid_usd_and_provider_billing_flags() {
        for (available, invoiced, exhausted) in [
            ("19.1250", false, false),
            ("0", false, true),
            ("0", true, false),
        ] {
            let data = json!({"available_balance_usd":available, "used_balance_usd":"2.375",
                "invoice_billing_enabled":invoiced, "balance_exhausted":exhausted});
            let (mock_url, server) = mock(vec![("200 OK", data.to_string())]);
            let url = mock_url.replace(
                "/v1/voices",
                BALANCE_ENDPOINT
                    .strip_prefix("https://api.soniox.com")
                    .unwrap(),
            );
            let balance = balance_at(&url, "org-test").unwrap();
            assert_eq!(balance.available, available.parse::<f64>().unwrap());
            assert_eq!(balance.used, 2.375);
            assert_eq!((balance.invoiced, balance.exhausted), (invoiced, exhausted));
            let request = server.join().unwrap().pop().unwrap();
            assert!(
                request
                    .line
                    .starts_with("GET /v1/organization/balance HTTP/")
            );
            assert!(request.headers.contains("authorization: bearer org-test"));
            assert!(request.body.is_empty());
        }
    }

    #[test]
    fn balance_rejects_invalid_amounts_and_sanitizes_denials() {
        for (available, used) in [("NaN", "0"), ("-1", "0"), ("0", "1e999"), ("0", "invalid")] {
            let data = json!({"available_balance_usd":available, "used_balance_usd":used,
                "invoice_billing_enabled":false, "balance_exhausted":false});
            let (url, server) = mock(vec![("200 OK", data.to_string())]);
            assert_eq!(
                balance_at(&url, "org-test").unwrap_err(),
                "Soniox sent an invalid response."
            );
            server.join().unwrap();
        }
        let (url, server) = mock(vec![("403 Forbidden", "private provider content".into())]);
        let error = balance_at(&url, "org-test").unwrap_err();
        assert_eq!(
            error,
            "Soniox returned HTTP 403. Use an organization API key with Balance permission."
        );
        server.join().unwrap();
    }

    #[test]
    fn list_follows_encoded_cursors_and_checks_the_current_model() {
        let first = json!({"voices":[voice("one", &[("tts-rt-v1-preview", "ready"), (MODEL,"processing")])], "next_page_cursor":"page+2/"});
        let second = json!({"voices":[voice("two", &[(MODEL,"ready")]),voice("three", &[("tts-rt-v1","ready")]),voice("four",&[(MODEL,"failed")])],"next_page_cursor":null});
        let (url, server) = mock(vec![
            ("200 OK", first.to_string()),
            ("200 OK", second.to_string()),
        ]);
        let voices = list_at(&url, "test-key").unwrap();
        assert_eq!(
            voices.iter().map(Voice::status).collect::<Vec<_>>(),
            ["processing", "ready", "not_computed", "error"]
        );
        assert!(voices[1].is_ready());
        assert!(!voices[2].is_ready());
        assert_eq!(voices[1].id, "two");
        let seen = server.join().unwrap();
        assert!(seen[0].line.starts_with("GET /v1/voices HTTP/"));
        assert!(
            seen[1]
                .line
                .starts_with("GET /v1/voices?cursor=page%2B2%2F HTTP/")
        );
        assert!(
            seen.iter()
                .all(|r| r.headers.contains("authorization: bearer test-key"))
        );
    }

    #[test]
    fn create_posts_recording_and_name_as_multipart() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("recording.wav");
        let sample = b"RIFF\0\0WAVE\xff";
        std::fs::write(&path, sample).unwrap();
        let (url, server) = mock(vec![(
            "201 Created",
            voice("created", &[(MODEL, "processing")]).to_string(),
        )]);
        let created = create_at(&url, "test-key", " Test voice ", &path).unwrap();
        assert_eq!(created.name, "Test voice");
        let request = server.join().unwrap().pop().unwrap();
        assert!(request.line.starts_with("POST /v1/voices HTTP/"));
        assert!(request.headers.contains("authorization: bearer test-key"));
        assert!(request.headers.contains("multipart/form-data; boundary="));
        let fields = String::from_utf8_lossy(&request.body);
        assert!(fields.contains("name=\"name\"\r\n\r\nTest voice\r\n"));
        assert!(fields.contains("name=\"file\"; filename=\"recording.wav\""));
        assert!(
            request
                .body
                .windows(sample.len())
                .any(|bytes| bytes == sample)
        );
        assert!(!fields.contains("test-key"));
    }

    #[test]
    fn invalid_uploads_fail_locally_and_errors_omit_remote_content() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let invalid = "Bad voice\nname";
        assert!(
            create_at("invalid", "test-key", invalid, file.path())
                .unwrap_err()
                .contains("name")
        );
        for size in [0, MAX_UPLOAD + 1] {
            file.as_file().set_len(size).unwrap();
            assert!(
                create_at("invalid", "test-key", "voice", file.path())
                    .unwrap_err()
                    .contains("35 MB")
            );
        }
        let (url, server) = mock(vec![("401 Unauthorized", "private remote details".into())]);
        let error = list_at(&url, "test-key").unwrap_err();
        assert!(error.contains("401"));
        assert!(!error.contains("private"));
        assert!(!error.contains("test-key"));
        server.join().unwrap();
    }
}
