mod clock;
mod original;

use original::OriginalAudio;
pub(crate) use original::Resampler;

use std::mem;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD as BASE64};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio::sync::mpsc::{self, Receiver, Sender};
use tokio::time::{Instant, interval, timeout};
use tokio_tungstenite::{
    Connector, MaybeTlsStream, WebSocketStream, connect_async_tls_with_config,
    tungstenite::{
        Error, Message, client::IntoClientRequest, error::TlsError, http::HeaderValue,
        protocol::WebSocketConfig,
    },
};

const STT_URL: &str = "wss://stt-rt.soniox.com/transcribe-websocket";
const TTS_URL: &str = "wss://tts-rt.soniox.com/tts-websocket";
const IO_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_TEXT: usize = 32 * 1024;
// The Windows client has 45 seconds of playback capacity.
const MAX_AUDIO: usize = 40 * 48_000 * 2;
const STREAM_ID: &str = "speech";
type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Translation {
    pub source: Option<String>,
    pub target: String,
    pub original_when_same: bool,
}

fn tls_connector(certificate: std::io::Result<Vec<u8>>) -> Result<Option<Connector>> {
    let der = match certificate {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => bail!("Could not read the locally configured Soniox CA certificate"),
    };
    let mut roots =
        rustls::RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    roots
        .add(der.into())
        .context("Invalid Soniox CA certificate")?;
    let config = rustls::ClientConfig::builder()
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(Some(Connector::Rustls(Arc::new(config))))
}

async fn connect(url: &str, key: &str, ca_path: Option<&Path>) -> Result<Socket> {
    let mut request = url.into_client_request()?;
    let mut authorization = HeaderValue::from_str(&format!("Bearer {key}"))
        .map_err(|_| anyhow!("invalid Soniox credential format"))?;
    authorization.set_sensitive(true);
    request.headers_mut().insert("authorization", authorization);
    let config = WebSocketConfig::default()
        .max_message_size(Some(1024 * 1024))
        .max_frame_size(Some(1024 * 1024));
    let connector = if let Some(path) = ca_path.filter(|_| matches!(url, STT_URL | TTS_URL)) {
        tls_connector(tokio::fs::read(path).await)?
    } else {
        None
    };
    let (socket, _) = timeout(
        IO_TIMEOUT,
        connect_async_tls_with_config(request, Some(config), true, connector),
    )
    .await
    .context("Soniox connection timed out")?
    .map_err(handshake_error)?;
    Ok(socket)
}

fn handshake_error(error: Error) -> anyhow::Error {
    match error {
        Error::Http(response) => anyhow!(
            "Soniox handshake returned HTTP {}",
            response.status().as_u16()
        ),
        Error::Io(error) => match error
            .get_ref()
            .and_then(|cause| cause.downcast_ref::<rustls::Error>())
        {
            Some(cause) => tls_failure(cause),
            None => anyhow!("Soniox network connection failed ({:?})", error.kind()),
        },
        Error::Tls(TlsError::Rustls(error)) => tls_failure(&error),
        Error::Tls(error) => anyhow!("Soniox TLS connection failed: {error}"),
        Error::Protocol(_) => anyhow!("Soniox ended the WebSocket handshake unexpectedly"),
        _ => anyhow!("Soniox connection failed"),
    }
}

fn tls_failure(error: &rustls::Error) -> anyhow::Error {
    match error {
        rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer) => {
            anyhow!(
                "The local engine does not trust the certificate authority on the Soniox connection."
            )
        }
        _ => anyhow!("Soniox TLS connection failed: {error}"),
    }
}

async fn send(socket: &mut Socket, message: Message) -> Result<()> {
    timeout(IO_TIMEOUT, socket.send(message))
        .await
        .context("Soniox send timed out")?
        .map_err(|_| anyhow!("Soniox send failed"))
}

fn payload(value: Value) -> Message {
    Message::text(value.to_string())
}

fn event(frame: Option<Result<Message, Error>>) -> Result<Option<Value>> {
    let frame = frame
        .context("Soniox disconnected")?
        .map_err(|_| anyhow!("Soniox read failed"))?;
    let text = match frame {
        Message::Ping(_) | Message::Pong(_) => return Ok(None),
        Message::Text(text) => text,
        Message::Close(_) => bail!("Soniox closed before completion"),
        _ => bail!("unexpected Soniox frame"),
    };
    let response: Value =
        serde_json::from_str(text.as_str()).map_err(|_| anyhow!("invalid Soniox response"))?;
    ensure!(response.is_object(), "invalid Soniox response");
    if let Some(code) = response.get("error_code") {
        if code.as_u64() == Some(402) {
            let message = match response["error_type"].as_str() {
                Some("organization_balance_exhausted") => {
                    "Add funds to the organization in Soniox Billing."
                }
                Some("organization_monthly_budget_exhausted") => {
                    "The Soniox organization reached its monthly budget."
                }
                Some("project_monthly_budget_exhausted") => {
                    "The Soniox project reached its monthly budget."
                }
                _ => "Check the organization balance and project budget in Soniox.",
            };
            bail!("Soniox payment required (402). {message}");
        }
        bail!(
            "Soniox request failed (code {})",
            code.as_u64().unwrap_or(0)
        );
    }
    Ok(Some(response))
}

#[derive(Default)]
struct PendingTranslation {
    text: String,
    contains_other_source: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum Turn {
    Text(String),
    Original(Vec<u8>),
}

impl PendingTranslation {
    fn finish(
        &mut self,
        original: Option<&mut OriginalAudio<'_>>,
        prefer_spanish_times: bool,
    ) -> Option<Turn> {
        let Self {
            text,
            contains_other_source,
        } = mem::take(self);
        let no_translation = text.trim().is_empty();
        let audio = original.and_then(|audio| audio.finish(no_translation));
        if no_translation {
            return audio.map(Turn::Original);
        }
        let spoken = if prefer_spanish_times && !contains_other_source {
            clock::spanish_answer_for_synthesis(&text)
        } else {
            None
        };
        Some(Turn::Text(spoken.unwrap_or(text)))
    }
}

fn utterances(
    pending: &mut PendingTranslation,
    response: &Value,
    prefer_spanish_times: bool,
    mut original: Option<&mut OriginalAudio<'_>>,
) -> Result<Vec<Turn>> {
    let mut ready = Vec::new();
    if let Some(tokens) = response["tokens"].as_array() {
        for token in tokens.iter().filter(|token| token["is_final"] == true) {
            let text = token["text"]
                .as_str()
                .context("missing Soniox token text")?;
            if matches!(text, "<end>" | "<fin>") {
                ready.extend(pending.finish(original.as_deref_mut(), prefer_spanish_times));
            } else if token["translation_status"] == "translation" {
                ensure!(
                    pending.text.len() + text.len() <= MAX_TEXT,
                    "translated utterance too long"
                );
                pending.text.push_str(text);
                pending.contains_other_source |=
                    prefer_spanish_times && token["source_language"] != "es";
            } else if let Some(audio) = original.as_deref_mut() {
                audio.observe(token);
            }
        }
    }
    if response["finished"] == true {
        ready.extend(pending.finish(original, prefer_spanish_times));
    }
    Ok(ready)
}

async fn transcribe(
    url: &str,
    key: &str,
    languages: &Translation,
    sample_rate: u32,
    mut input: Receiver<Vec<u8>>,
    turns: Sender<Turn>,
    ca_path: Option<&Path>,
) -> Result<()> {
    let mut socket = connect(url, key, ca_path).await?;
    let mut config = json!({
        "model": "stt-rt-v6", "audio_format": "pcm_s16le", "sample_rate": sample_rate,
        "num_channels": 1, "enable_endpoint_detection": true, "max_endpoint_delay_ms": 1000,
        "translation": { "type": "one_way", "target_language": languages.target }
    });
    if let Some(source) = &languages.source {
        config["language_hints"] = json!([source]);
    }
    send(&mut socket, payload(config)).await?;

    let mut pending = PendingTranslation::default();
    let mut original = languages
        .original_when_same
        .then(|| OriginalAudio::new(&languages.target, sample_rate));
    let prefer_spanish_times =
        languages.source.as_deref() == Some("es") && languages.target == "en";
    let mut ending = false;
    let mut sent_audio = false;
    let mut heartbeat = interval(Duration::from_secs(5));
    heartbeat.tick().await;
    let mut last_response = Instant::now();
    loop {
        tokio::select! {
            chunk = input.recv(), if !ending => match chunk {
                Some(bytes) if bytes.is_empty() => continue,
                Some(bytes) => {
                    ensure!(bytes.len().is_multiple_of(2), "incomplete PCM input sample");
                    if let Some(audio) = &mut original {
                        audio.push(&bytes);
                    }
                    send(&mut socket, Message::binary(bytes)).await?;
                    sent_audio = true;
                }
                None if !sent_audio => return Ok(()),
                None => {
                    send(&mut socket, Message::text("")).await?;
                    ending = true;
                    last_response = Instant::now();
                }
            },
            frame = socket.next() => {
                let Some(response) = event(frame)? else { continue };
                last_response = Instant::now();
                for turn in utterances(&mut pending, &response, prefer_spanish_times, original.as_mut())? {
                    turns.send(turn).await.map_err(|_| anyhow!("Soniox playback ended"))?;
                }
                if response["finished"] == true {
                    ensure!(ending, "Soniox ended transcription before input finished");
                    return Ok(());
                }
            }
            _ = heartbeat.tick() => {
                ensure!(last_response.elapsed() < IO_TIMEOUT, "Soniox transcription timed out");
                if !ending {
                    send(&mut socket, payload(json!({"type": "ping"}))).await?;
                }
            }
        }
    }
}

#[derive(Default)]
struct Audio {
    bytes: usize,
    trailing_byte: Option<u8>,
    ended: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Speech {
    Start,
    Pcm(Vec<u8>),
    End,
}

impl Audio {
    async fn forward(&mut self, response: &Value, output: &Sender<Speech>) -> Result<bool> {
        ensure!(
            response["stream_id"] == STREAM_ID,
            "unexpected Soniox synthesis stream"
        );
        let first = self.bytes < 2;
        let mut pcm = Vec::new();
        if let Some(audio) = response["audio"].as_str() {
            ensure!(!self.ended, "Soniox sent audio after its final chunk");
            pcm = BASE64
                .decode(audio)
                .map_err(|_| anyhow!("invalid Soniox audio encoding"))?;
            self.bytes += pcm.len();
            ensure!(self.bytes <= MAX_AUDIO, "synthesized utterance too long");
            if let Some(previous) = self.trailing_byte.take() {
                pcm.insert(0, previous);
            }
            if !pcm.len().is_multiple_of(2) {
                self.trailing_byte = pcm.pop();
            }
        }
        self.ended |= response["audio_end"] == true;
        let terminated = response["terminated"] == true;
        ensure!(
            !self.ended || self.trailing_byte.is_none(),
            "incomplete PCM sample"
        );
        ensure!(
            !terminated || (self.ended && self.bytes > 0),
            "incomplete Soniox synthesis"
        );
        if !pcm.is_empty() {
            if first {
                output.send(Speech::Start).await?;
            }
            output.send(Speech::Pcm(pcm)).await?;
        }
        if terminated {
            output.send(Speech::End).await?;
        }
        Ok(terminated)
    }
}

async fn speak(
    socket: &mut Socket,
    target: &str,
    voice: &str,
    text: &str,
    output: &Sender<Speech>,
) -> Result<()> {
    send(
        socket,
        payload(json!({
            "model": "tts-rt-v2", "language": target, "voice": voice, "audio_format": "pcm_s16le",
            "sample_rate": 48000, "stream_id": STREAM_ID
        })),
    )
    .await?;
    let spoken = clock::for_synthesis(text, target);
    let mut text = spoken.as_ref();
    while !text.is_empty() {
        // Soniox limits each text message to 5000 characters. Preserve UTF-8 boundaries.
        let (chunk, rest) = text.split_at(text.floor_char_boundary(5000));
        send(
            socket,
            payload(json!({
                "text": chunk, "text_end": rest.is_empty(), "stream_id": STREAM_ID
            })),
        )
        .await?;
        text = rest;
    }
    let mut audio = Audio::default();
    loop {
        let frame = timeout(IO_TIMEOUT, socket.next())
            .await
            .context("Soniox synthesis timed out")?;
        if let Some(response) = event(frame)?
            && audio.forward(&response, output).await?
        {
            return Ok(());
        }
    }
}

async fn synthesize(
    url: &str,
    key: &str,
    target: &str,
    voice: &str,
    mut turns: Receiver<Turn>,
    output: &Sender<Speech>,
    ca_path: Option<&Path>,
) -> Result<()> {
    let mut socket = None;
    loop {
        let turn = if let Some(socket) = &mut socket {
            match timeout(Duration::from_secs(20), turns.recv()).await {
                Ok(turn) => turn,
                Err(_) => {
                    send(socket, payload(json!({"keep_alive": true}))).await?;
                    continue;
                }
            }
        } else {
            turns.recv().await
        };
        match turn {
            Some(Turn::Text(text)) => {
                if socket.is_none() {
                    socket = Some(connect(url, key, ca_path).await?);
                }
                speak(
                    socket.as_mut().expect("synthesis socket connected"),
                    target,
                    voice,
                    &text,
                    output,
                )
                .await?;
            }
            Some(Turn::Original(pcm)) => {
                output.send(Speech::Start).await?;
                for chunk in pcm.chunks(8192) {
                    output.send(Speech::Pcm(chunk.to_vec())).await?;
                }
                output.send(Speech::End).await?;
            }
            None => return Ok(()),
        }
    }
}

pub async fn translate(
    key: &str,
    languages: &Translation,
    voice: &str,
    sample_rate: u32,
    input: Receiver<Vec<u8>>,
    output: Sender<Speech>,
    ca_path: &Path,
) -> Result<()> {
    translate_via(
        (STT_URL, TTS_URL, Some(ca_path)),
        key,
        languages,
        voice,
        sample_rate,
        input,
        output,
    )
    .await
}

async fn translate_via(
    urls: (&str, &str, Option<&Path>),
    key: &str,
    languages: &Translation,
    voice: &str,
    sample_rate: u32,
    input: Receiver<Vec<u8>>,
    output: Sender<Speech>,
) -> Result<()> {
    let (texts, utterances) = mpsc::channel(4);
    let (stt_url, tts_url, ca_path) = urls;
    let stt = transcribe(stt_url, key, languages, sample_rate, input, texts, ca_path);
    let tts = synthesize(
        tts_url,
        key,
        &languages.target,
        voice,
        utterances,
        &output,
        ca_path,
    );
    tokio::pin!(stt, tts);
    let pipeline = async {
        tokio::select! {
            // Drain accepted utterances even if transcription fails after a completed turn.
            result = &mut stt => { tts.await?; result },
            result = &mut tts => { result?; stt.await },
        }
    };
    tokio::select! {
        result = pipeline => result,
        _ = output.closed() => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn untrusted_tls_certificate_has_an_actionable_connection_error() {
        let certificate =
            rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer);
        let wrapped = Error::Io(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            certificate.clone(),
        ));
        let expected =
            "The local engine does not trust the certificate authority on the Soniox connection.";
        assert_eq!(handshake_error(wrapped).to_string(), expected);
        assert_eq!(
            handshake_error(Error::Tls(certificate.into())).to_string(),
            expected
        );
    }

    #[test]
    fn default_tls_is_preserved_and_invalid_custom_ca_is_rejected() {
        let missing = std::io::Error::from(std::io::ErrorKind::NotFound);
        assert!(tls_connector(Err(missing)).unwrap().is_none());
        assert!(tls_connector(Ok(b"invalid certificate".to_vec())).is_err());
    }

    #[test]
    fn tls_client_can_select_a_crypto_provider_for_live_sockets() {
        let _client = rustls::ClientConfig::builder();
    }

    #[test]
    fn speaks_only_final_translations_once_at_boundaries_and_eof() {
        let mut pending = PendingTranslation::default();
        let start = json!({"tokens": [
            {"text": "bonjour", "is_final": true, "translation_status": "original"},
            {"text": "Hel", "is_final": true, "translation_status": "translation"},
            {"text": "p", "is_final": false, "translation_status": "translation"}
        ]});
        assert!(
            utterances(&mut pending, &start, false, None)
                .unwrap()
                .is_empty()
        );
        let end = json!({"tokens": [
            {"text": "lo.", "is_final": true, "translation_status": "translation"},
            {"text": "<end>", "is_final": true},
            {"text": "<fin>", "is_final": true},
            {"text": " Bye.", "is_final": true, "translation_status": "translation"}
        ], "finished": true});
        assert_eq!(
            utterances(&mut pending, &end, false, None).unwrap(),
            ["Hello.", " Bye."].map(|text| Turn::Text(text.into()))
        );
        assert!(
            utterances(&mut pending, &json!({"finished": true}), false, None)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn only_repairs_isolated_spanish_clock_answers_in_a_spanish_session() {
        for (first_source, last_source, prefer, expected) in [
            ("es", "es", true, "nine fifteen."),
            ("en", "es", true, "9 and 15."),
            ("es", "en", true, "9 and 15."),
            ("es", "es", false, "9 and 15."),
        ] {
            let mut pending = PendingTranslation::default();
            let response = json!({"tokens": [
                {"text":"9 and 1","is_final":true,"translation_status":"translation","source_language":first_source}
            ]});
            assert!(
                utterances(&mut pending, &response, prefer, None)
                    .unwrap()
                    .is_empty()
            );
            let response = json!({"tokens": [
                {"text":"5.","is_final":true,"translation_status":"translation","source_language":last_source},
                {"text":"<end>","is_final":true},
                {"text":"The numbers are 9 and 15.","is_final":true,"translation_status":"translation","source_language":"es"},
                {"text":"<end>","is_final":true},
                {"text":"9 and 5.","is_final":true,"translation_status":"translation","source_language":"es"}
            ], "finished": true});
            assert_eq!(
                utterances(&mut pending, &response, prefer, None).unwrap(),
                [
                    expected,
                    "The numbers are 9 and 15.",
                    if prefer { "nine oh five." } else { "9 and 5." }
                ]
                .map(|text| Turn::Text(text.into()))
            );
        }
    }

    #[tokio::test]
    async fn incoming_same_language_plays_original_pcm_without_opening_tts() {
        use tokio::net::TcpListener;
        use tokio_tungstenite::accept_async;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", listener.local_addr().unwrap());
        let languages = Translation {
            source: None,
            target: "es".into(),
            original_when_same: true,
        };
        let (input, mic) = mpsc::channel(1);
        let (audio, mut playback) = mpsc::channel(2);
        let pcm: Vec<_> = (0..24_000i16).flat_map(i16::to_le_bytes).collect();
        input.send(pcm.clone()).await.unwrap();
        drop(input);
        let bridge = translate_via(
            (&url, "ws://127.0.0.1:0", None),
            "test",
            &languages,
            "Maya",
            48_000,
            mic,
            audio,
        );
        let provider = async {
            let mut stt = accept_async(listener.accept().await.unwrap().0)
                .await
                .unwrap();
            event(stt.next().await).unwrap();
            assert_eq!(
                stt.next().await.unwrap().unwrap(),
                Message::binary(pcm.clone())
            );
            assert_eq!(stt.next().await.unwrap().unwrap(), Message::text(""));
            stt.send(payload(json!({"tokens":[
                {"text":"Hola","is_final":true,"translation_status":"none","language":"es","start_ms":200,"end_ms":260},
                {"text":"<end>","is_final":true}
            ], "finished":true}))).await.unwrap();

            assert_eq!(playback.recv().await, Some(Speech::Start));
            let mut original = Vec::new();
            loop {
                match playback.recv().await {
                    Some(Speech::Pcm(bytes)) => original.extend(bytes),
                    Some(Speech::End) => break,
                    other => panic!("unexpected playback event: {other:?}"),
                }
            }
            assert_eq!(original, pcm[80 * 96..380 * 96]);
            assert!(playback.recv().await.is_none());
        };
        let (result, ()) = timeout(Duration::from_secs(5), async {
            tokio::join!(bridge, provider)
        })
        .await
        .unwrap();
        result.unwrap();
    }

    #[test]
    fn same_language_replay_never_duplicates_a_translated_or_mixed_turn() {
        let mut audio = OriginalAudio::new("es", 48_000);
        audio.push(&vec![0; 48000]);
        let token = |lang, start, end| json!({"text":"speech","is_final":true,"translation_status":"original","language":lang,"start_ms":start,"end_ms":end});
        let end = json!({"text":"<end>","is_final":true});
        let translated = json!({"text":"Hola.","is_final":true,"translation_status":"translation"});
        let response = json!({"tokens":[token("es", 0, 100), token("en", 100, 200), end.clone(), token("es", 200, 300), translated, end]});
        let turns = utterances(
            &mut PendingTranslation::default(),
            &response,
            false,
            Some(&mut audio),
        )
        .unwrap();
        assert_eq!(turns, [Turn::Text("Hola.".into())]);
    }

    #[tokio::test]
    async fn emits_whole_samples_across_chunks_and_limits_the_entire_utterance() {
        let mut audio = Audio::default();
        let (output, mut events) = mpsc::channel(8);
        let chunk = |bytes: &[u8], end| json!({"stream_id": STREAM_ID, "audio": BASE64.encode(bytes), "audio_end": end});
        let terminal = json!({"stream_id": STREAM_ID, "terminated": true});
        assert!(!audio.forward(&chunk(&[1], false), &output).await.unwrap());
        assert!(events.try_recv().is_err());
        assert!(
            !audio
                .forward(&chunk(&[2, 3], false), &output)
                .await
                .unwrap()
        );
        assert_eq!(events.recv().await, Some(Speech::Start));
        assert_eq!(events.recv().await, Some(Speech::Pcm(vec![1, 2])));
        assert!(audio.forward(&terminal, &output).await.is_err());
        assert!(!audio.forward(&chunk(&[4], true), &output).await.unwrap());
        assert_eq!(events.recv().await, Some(Speech::Pcm(vec![3, 4])));
        assert!(audio.forward(&terminal, &output).await.unwrap());
        assert_eq!(events.recv().await, Some(Speech::End));
        assert!(
            audio
                .forward(&chunk(&[5, 6], false), &output)
                .await
                .is_err()
        );
        let mut full = Audio {
            bytes: MAX_AUDIO - 2,
            ..Audio::default()
        };
        assert!(!full.forward(&chunk(&[1, 2], false), &output).await.unwrap());
        assert!(full.forward(&chunk(&[3, 4], true), &output).await.is_err());
        assert!(
            Audio::default()
                .forward(&chunk(&[1], true), &output)
                .await
                .is_err()
        );
    }

    #[test]
    fn provider_errors_omit_response_contents() {
        let failure = payload(json!({"error_code": 401, "error_message": "sensitive details"}));
        assert_eq!(
            event(Some(Ok(failure))).unwrap_err().to_string(),
            "Soniox request failed (code 401)"
        );
        let billing = payload(
            json!({"error_code":402,"error_type":"organization_balance_exhausted","error_message":"sensitive details"}),
        );
        assert_eq!(
            event(Some(Ok(billing))).unwrap_err().to_string(),
            "Soniox payment required (402). Add funds to the organization in Soniox Billing."
        );
    }

    #[tokio::test]
    async fn local_sockets_translate_pcm_and_drain_confirmed_turns_on_failure() {
        use tokio::net::TcpListener;
        use tokio_tungstenite::accept_async;

        for (source, target, fail_after_endpoint, (start, end, expected)) in [
            (
                Some("es"),
                "en",
                false,
                (
                    "At 9",
                    ":15, with 19 guests.",
                    "At nine fifteen, with 19 guests.",
                ),
            ),
            (Some("es"), "en", false, ("9 and 1", "5.", "nine fifteen.")),
            (None, "pt", true, ("Às 9", ":15.", "Às 9:15.")),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("ws://{}", listener.local_addr().unwrap());
            let (input, mic) = mpsc::channel(1);
            let (audio, mut playback) = mpsc::channel(1);
            input.send(vec![10, 0]).await.unwrap();
            drop(input);
            let languages = Translation {
                source: source.map(String::from),
                target: target.into(),
                original_when_same: false,
            };
            let bridge = translate_via(
                (&url, &url, None),
                "test",
                &languages,
                "Maya",
                16_000,
                mic,
                audio,
            );
            let provider = async {
                let mut stt = accept_async(listener.accept().await.unwrap().0)
                    .await
                    .unwrap();
                let config = event(stt.next().await).unwrap().unwrap();
                assert_eq!(config["audio_format"], "pcm_s16le");
                assert_eq!(config["sample_rate"], 16000);
                assert_eq!(config["num_channels"], 1);
                assert_eq!(
                    config["translation"],
                    json!({"type":"one_way","target_language":target})
                );
                assert_eq!(
                    config.get("language_hints").cloned(),
                    source.map(|s| json!([s]))
                );
                assert_eq!(config["enable_endpoint_detection"], true);
                assert_eq!(config["max_endpoint_delay_ms"], 1000);
                assert!(config.get("api_key").is_none());
                assert_eq!(
                    stt.next().await.unwrap().unwrap(),
                    Message::binary(vec![10, 0])
                );
                assert_eq!(stt.next().await.unwrap().unwrap(), Message::text(""));
                stt.send(payload(json!({"tokens": [
                    {"text":"A las nueve y quince","is_final":true,"translation_status":"original"},
                    {"text":start,"is_final":true,"translation_status":"translation","source_language":source}
                ]})))
                .await
                .unwrap();
                stt.send(payload(json!({"tokens": [
                    {"text":end,"is_final":true,"translation_status":"translation","source_language":source},
                    {"text":"<end>","is_final":true}
                ]})))
                .await
                .unwrap();
                let last = if fail_after_endpoint {
                    json!({"error_code": 503})
                } else {
                    json!({"finished": true})
                };
                stt.send(payload(last)).await.unwrap();

                let mut tts = accept_async(listener.accept().await.unwrap().0)
                    .await
                    .unwrap();
                let config = event(tts.next().await).unwrap().unwrap();
                assert_eq!(config["voice"], "Maya");
                assert_eq!(config["language"], target);
                assert_eq!(config["audio_format"], "pcm_s16le");
                assert_eq!(config["sample_rate"], 48000);
                let text = event(tts.next().await).unwrap().unwrap();
                assert_eq!(
                    text,
                    json!({"stream_id": STREAM_ID, "text": expected, "text_end": true})
                );
                tts.send(payload(json!({"stream_id": STREAM_ID, "audio": "AQI="})))
                    .await
                    .unwrap();
                assert_eq!(playback.recv().await, Some(Speech::Start));
                assert_eq!(playback.recv().await, Some(Speech::Pcm(vec![1, 2])));
                tts.send(payload(
                    json!({"stream_id": STREAM_ID, "audio": "AwQ=", "audio_end": true}),
                ))
                .await
                .unwrap();
                assert_eq!(playback.recv().await, Some(Speech::Pcm(vec![3, 4])));
                tts.send(payload(json!({"stream_id": STREAM_ID, "terminated": true})))
                    .await
                    .unwrap();
                assert_eq!(playback.recv().await, Some(Speech::End));
            };
            let (result, ()) = timeout(Duration::from_secs(5), async {
                tokio::join!(bridge, provider)
            })
            .await
            .expect("bridge deadlocked");
            assert_eq!(result.is_err(), fail_after_endpoint);
            assert!(playback.recv().await.is_none());
        }
    }
}
