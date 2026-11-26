mod languages;
mod relay;
mod soniox;
mod voice_id;

use anyhow::{Result, bail, ensure};
use axum::{
    Json, Router,
    extract::{OriginalUri, State, WebSocketUpgrade},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
};
use serde_json::{Value, json};
use std::{
    env,
    ffi::OsString,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::Semaphore,
    time::timeout,
};

const DOCKER_PORT: u16 = 18765;
const LOCAL_PORT: u16 = 18766;

struct Runtime {
    address: SocketAddr,
    secrets: PathBuf,
}

impl Runtime {
    fn parse(args: &[OsString]) -> Result<Self> {
        match args {
            [] => Ok(Self {
                address: ([0, 0, 0, 0], DOCKER_PORT).into(),
                secrets: PathBuf::from("/run/bridge-secrets"),
            }),
            [flag, dir] if flag == "--local" && Path::new(dir).is_absolute() => Ok(Self {
                address: ([127, 0, 0, 1], LOCAL_PORT).into(),
                secrets: PathBuf::from(dir),
            }),
            _ => {
                bail!("Use --local with an absolute secrets directory, or no arguments for Docker.")
            }
        }
    }
}

struct Direction {
    language: String,
    voice: String,
    slot: Arc<Semaphore>,
    failures: Mutex<(u64, Option<String>)>,
}

impl Direction {
    fn new(prefix: &str, language: &str, voice: &str) -> Self {
        Self {
            language: env::var(format!("{prefix}_LANGUAGE")).unwrap_or_else(|_| language.into()),
            voice: env::var(format!("{prefix}_VOICE")).unwrap_or_else(|_| voice.into()),
            slot: Arc::new(Semaphore::new(1)),
            failures: Mutex::default(),
        }
    }
}

struct Settings {
    outgoing: Arc<Direction>,
    incoming: Arc<Direction>,
    secrets: PathBuf,
}

async fn read_key(secrets: &Path) -> Option<String> {
    let contents = tokio::fs::read_to_string(secrets.join("soniox.key"))
        .await
        .ok()?;
    let key = contents.trim();
    (!key.is_empty() && !key.chars().any(char::is_whitespace)).then(|| key.into())
}

async fn session_voice(outgoing: bool, secrets: &Path, fallback: &str) -> Result<String> {
    if !outgoing {
        return Ok(fallback.to_owned());
    }
    match tokio::fs::read_to_string(secrets.join(voice_id::FILE_NAME)).await {
        Ok(contents) => {
            let id = contents.trim_end_matches(['\r', '\n']);
            ensure!(
                voice_id::is_voice_id(id),
                "Invalid outgoing voice ID. Save the voice again in Settings."
            );
            Ok(id.to_owned())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(fallback.to_owned()),
        Err(_) => bail!("Could not read the outgoing voice. Check the voice file permissions."),
    }
}

async fn health(State(settings): State<Arc<Settings>>) -> Json<Value> {
    let key_configured = read_key(&settings.secrets).await.is_some();
    let (count, error) = settings.outgoing.failures.lock().unwrap().clone();
    let (incoming_count, incoming_error) = settings.incoming.failures.lock().unwrap().clone();
    Json(
        json!({"service":"soniox-bridge", "pid":std::process::id(), "key_configured":key_configured,
        "default_outgoing_language":settings.outgoing.language,
        "default_incoming_language":settings.incoming.language,
        "outgoing_error_count":count, "outgoing_error":error,
        "incoming_error_count":incoming_count, "incoming_error":incoming_error,
        "outgoing_active":settings.outgoing.slot.available_permits() == 0,
        "incoming_active":settings.incoming.slot.available_permits() == 0}),
    )
}

async fn accept_audio(
    State(settings): State<Arc<Settings>>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    if headers.contains_key("origin") {
        return StatusCode::FORBIDDEN.into_response();
    }
    let outgoing = uri.path() == "/ws/audio";
    let direction = if outgoing {
        settings.outgoing.clone()
    } else {
        settings.incoming.clone()
    };
    let Some(key) = read_key(&settings.secrets).await else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "Save a Soniox API key in Settings before starting audio.",
        )
            .into_response();
    };
    let Ok(slot) = direction.slot.clone().try_acquire_owned() else {
        return (
            StatusCode::CONFLICT,
            "This audio channel is already in use.",
        )
            .into_response();
    };
    let delivery = relay::Delivery::from_headers(&headers);
    upgrade
        .max_frame_size(relay::MAX_FRAME)
        .max_message_size(relay::MAX_FRAME)
        .on_upgrade(move |socket| async move {
            let _slot = slot;
            let result = async {
                let voice = session_voice(outgoing, &settings.secrets, &direction.voice).await?;
                let path = settings.secrets.join("languages.json");
                let ca_path = settings.secrets.join("soniox-ca.der");
                let preferences = relay::Preferences {
                    path: &path,
                    outgoing,
                    fallback: &direction.language,
                };
                let (key, voice) = (&key, &voice);
                let ca_path = ca_path.as_path();
                relay::run(
                    socket,
                    preferences,
                    delivery,
                    |languages, rate, input, output| async move {
                        soniox::translate(key, &languages, voice, rate, input, output, ca_path)
                            .await
                    },
                )
                .await
            }
            .await;
            if let Err(error) = result {
                eprintln!("Audio session closed: {error}");
                let mut failures = direction.failures.lock().unwrap();
                failures.0 += 1;
                failures.1 = Some(error.to_string());
            }
        })
}

async fn check_http() -> Result<()> {
    let mut stream = TcpStream::connect(SocketAddr::from(([127, 0, 0, 1], DOCKER_PORT))).await?;
    stream
        .write_all(b"GET /health HTTP/1.0\r\nHost: localhost\r\n\r\n")
        .await?;
    let mut reply = String::new();
    stream.read_to_string(&mut reply).await?;
    ensure!(
        reply.starts_with("HTTP/1.0 200") || reply.starts_with("HTTP/1.1 200"),
        "health check failed"
    );
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if matches!(args.as_slice(), [flag] if flag == "--healthcheck") {
        return timeout(Duration::from_secs(2), check_http()).await?;
    }
    let runtime = Runtime::parse(&args)?;
    let app = Router::new()
        .route("/health", get(health))
        .route("/ws/audio", get(accept_audio))
        .route("/ws/listen", get(accept_audio))
        .with_state(Arc::new(Settings {
            outgoing: Arc::new(Direction::new("OUT", "en", "Adrian")),
            incoming: Arc::new(Direction::new("IN", "es", "Maya")),
            secrets: runtime.secrets,
        }));
    let listener = TcpListener::bind(runtime.address).await?;
    eprintln!("Voice bridge listening on {}.", runtime.address);
    axum::serve(listener, app).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_runtime_is_loopback_only_on_a_distinct_port() {
        let local = std::env::temp_dir();
        let runtime = Runtime::parse(&["--local".into(), local.clone().into()]).unwrap();
        assert_eq!(runtime.address, SocketAddr::from(([127, 0, 0, 1], 18766)));
        assert_eq!(runtime.secrets, local);
        let docker = Runtime::parse(&[]).unwrap();
        assert_eq!(docker.address, SocketAddr::from(([0, 0, 0, 0], 18765)));
        assert!(Runtime::parse(&["--local".into(), "relative".into()]).is_err());
        assert!(Runtime::parse(&["--local".into()]).is_err());
        assert!(Runtime::parse(&["--listen-all".into()]).is_err());
    }

    #[tokio::test]
    async fn voice_preference_is_read_for_each_outgoing_session_only() {
        let directory = std::env::temp_dir().join(format!("soniox-voice-{}", std::process::id()));
        std::fs::create_dir(&directory).unwrap();
        let path = directory.join(voice_id::FILE_NAME);
        for fallback in ["Adrian", "previous-out"] {
            assert_eq!(
                session_voice(true, &directory, fallback).await.unwrap(),
                fallback
            );
        }
        for id in [
            "12345678-90ab-cdef-0123-456789abcdef",
            "98765432-1234-4321-aaaa-0123456789ab",
        ] {
            std::fs::write(&path, format!("{id}\r\n")).unwrap();
            assert_eq!(
                session_voice(true, &directory, "previous-out")
                    .await
                    .unwrap(),
                id
            );
        }
        std::fs::write(&path, "malformed").unwrap();
        assert!(
            session_voice(true, &directory, "previous-out")
                .await
                .is_err()
        );
        assert_eq!(
            session_voice(false, &directory, "configured-in")
                .await
                .unwrap(),
            "configured-in"
        );
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }
}
