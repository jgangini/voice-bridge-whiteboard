use crate::{
    languages::Languages,
    soniox::{Resampler, Speech, Translation},
};
use anyhow::{Context, Result, bail, ensure};
use axum::extract::ws::{Message, WebSocket};
use std::{io::ErrorKind, path::Path, time::Duration};
use tokio::sync::mpsc::{self, Receiver, Sender};
use tokio::time::{Instant, MissedTickBehavior, interval_at, timeout};
use tokio_tungstenite::tungstenite::{Error as WebSocketError, error::ProtocolError};

const HEADER: usize = 16;
pub const MAX_FRAME: usize = HEADER + 8192;

// The Windows pilot prefixes each 20 ms mono PCM chunk with seq/rate/channels/timestamp.
fn input_frame(bytes: &[u8]) -> Result<(u32, Vec<u8>)> {
    ensure!(
        bytes.len() > HEADER && bytes.len() <= MAX_FRAME && bytes.len().is_multiple_of(2),
        "invalid PCM frame"
    );
    let rate = u16::from_le_bytes([bytes[4], bytes[5]]);
    ensure!(
        (8000..=65535).contains(&rate) && bytes[6..8] == 1u16.to_le_bytes(),
        "unsupported audio input format"
    );
    Ok((u32::from(rate), bytes[HEADER..].to_vec()))
}

fn output_frame(seq: u32, pcm: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(HEADER + pcm.len());
    bytes.extend(seq.to_le_bytes());
    bytes.extend(48000u16.to_le_bytes());
    bytes.extend(1u16.to_le_bytes());
    bytes.extend(0u64.to_le_bytes());
    bytes.extend(pcm);
    bytes
}

pub struct Preferences<'a> {
    pub path: &'a Path,
    pub outgoing: bool,
    pub fallback: &'a str,
}

#[derive(Debug, PartialEq, Eq)]
enum Route {
    Direct,
    Translate(Translation),
}

impl Preferences<'_> {
    async fn current(&self) -> Result<Route> {
        let bytes = match tokio::fs::read(self.path).await {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == ErrorKind::NotFound => {
                return Ok(Route::Translate(Translation {
                    source: None,
                    target: self.fallback.into(),
                    original_when_same: !self.outgoing,
                }));
            }
            Err(_) => bail!("Could not read language settings. Check the file permissions."),
        };
        let saved: Languages = serde_json::from_slice(&bytes)
            .context("Invalid language settings. Choose your languages again in Preview.")?;
        saved.validate().map_err(anyhow::Error::msg)?;
        if self.outgoing && saved.native == saved.outgoing {
            return Ok(Route::Direct);
        }
        Ok(Route::Translate(Translation {
            source: self.outgoing.then_some(saved.native),
            target: if self.outgoing {
                saved.outgoing
            } else {
                saved.incoming
            },
            original_when_same: !self.outgoing,
        }))
    }
}

async fn microphone(socket: &mut WebSocket) -> Result<Option<(u32, Vec<u8>)>> {
    loop {
        let message = match socket.recv().await.transpose() {
            Err(error) if local_session_closed(&error) => return Ok(None),
            result => result?,
        };
        match message {
            Some(Message::Binary(bytes)) => return Ok(Some(input_frame(&bytes)?)),
            Some(Message::Close(_)) | None => return Ok(None),
            Some(Message::Ping(_) | Message::Pong(_)) => {}
            _ => bail!("invalid audio message"),
        }
    }
}

fn local_session_closed(error: &axum::Error) -> bool {
    matches!(
        std::error::Error::source(error).and_then(|cause| cause.downcast_ref::<WebSocketError>()),
        Some(WebSocketError::Protocol(
            ProtocolError::ResetWithoutClosingHandshake
        ))
    )
}

struct Host<'a> {
    socket: WebSocket,
    preferences: Preferences<'a>,
    rate: u32,
    seq: u32,
    delivery: Delivery,
}

pub enum Delivery {
    Stream,
    Whole(Vec<u8>),
}

impl Delivery {
    pub fn from_headers(headers: &axum::http::HeaderMap) -> Self {
        if headers
            .get("x-voice-bridge-audio")
            .is_some_and(|v| v == "stream-v1")
        {
            Self::Stream
        } else {
            Self::Whole(Vec::new())
        }
    }
}

impl Host<'_> {
    async fn announce(&mut self, route: &Route) -> Result<()> {
        if let Delivery::Whole(buffer) = &mut self.delivery {
            buffer.clear();
        }
        let mode = serde_json::json!({"type": "outgoing_mode", "direct": *route == Route::Direct});
        self.socket
            .send(Message::Text(mode.to_string().into()))
            .await?;
        Ok(())
    }

    async fn speech(&mut self, event: Speech) -> Result<()> {
        match (&mut self.delivery, event) {
            (Delivery::Whole(buffer), Speech::Start) => buffer.clear(),
            (Delivery::Whole(buffer), Speech::Pcm(chunk)) => buffer.extend(chunk),
            (Delivery::Whole(buffer), Speech::End) => {
                let pcm = std::mem::take(buffer);
                self.play(&pcm).await?;
            }
            (Delivery::Stream, Speech::Pcm(chunk)) => self.play(&chunk).await?,
            (Delivery::Stream, boundary) => {
                let phase = if boundary == Speech::Start {
                    "start"
                } else {
                    "end"
                };
                let control = serde_json::json!({"type": "translated_audio", "phase": phase});
                self.socket
                    .send(Message::Text(control.to_string().into()))
                    .await?;
            }
        }
        Ok(())
    }

    async fn play(&mut self, pcm: &[u8]) -> Result<()> {
        if !pcm.is_empty() {
            self.socket
                .send(Message::Binary(output_frame(self.seq, pcm).into()))
                .await?;
            self.seq = self.seq.wrapping_add(1);
        }
        Ok(())
    }

    async fn finish_provider(
        &mut self,
        route: &Route,
        speech: &mut Receiver<Speech>,
        result: Result<()>,
    ) -> Result<Option<Route>> {
        while let Ok(event) = speech.try_recv() {
            let next = self.preferences.current().await?;
            if next != *route {
                return Ok(Some(next));
            }
            self.speech(event).await?;
        }
        result?;
        Ok(None)
    }
}

enum Event {
    Microphone(Vec<u8>),
    Playback(Speech),
    Closed,
    ProviderFinished(Result<()>),
    CheckMode,
}

fn packet(frame: Option<(u32, Vec<u8>)>, rate: u32) -> Result<Event> {
    let Some((next, pcm)) = frame else {
        return Ok(Event::Closed);
    };
    ensure!(next == rate, "audio input sample rate changed");
    Ok(Event::Microphone(pcm))
}

pub async fn run<F>(
    mut socket: WebSocket,
    preferences: Preferences<'_>,
    delivery: Delivery,
    translate: impl Fn(Translation, u32, Receiver<Vec<u8>>, Sender<Speech>) -> F,
) -> Result<()>
where
    F: Future<Output = Result<()>>,
{
    let Some((rate, pcm)) = timeout(Duration::from_secs(10), microphone(&mut socket))
        .await
        .context("No microphone audio received within 10 seconds")??
    else {
        return Ok(());
    };
    let mut host = Host {
        socket,
        rate,
        seq: 0,
        preferences,
        delivery,
    };
    let mut first = Some(pcm);
    let mut mode = host.preferences.current().await?;
    loop {
        host.announce(&mode).await?;
        let (input, mic) = mpsc::channel(256);
        let (output, mut speech) = mpsc::channel(2);
        let process = async {
            if let Route::Translate(languages) = &mode {
                translate(languages.clone(), rate, mic, output).await?;
            }
            Ok(())
        };
        let Some(next) = route(&mut host, &mode, first.take(), input, &mut speech, process).await?
        else {
            return Ok(());
        };
        mode = next;
    }
}

async fn route(
    host: &mut Host<'_>,
    active: &Route,
    mut first: Option<Vec<u8>>,
    input: Sender<Vec<u8>>,
    speech: &mut Receiver<Speech>,
    process: impl Future<Output = Result<()>>,
) -> Result<Option<Route>> {
    tokio::pin!(process);
    let mut resampler = Resampler::default();
    let translating = matches!(active, Route::Translate(_));
    let period = Duration::from_millis(100);
    let mut control = interval_at(Instant::now() + period, period);
    control.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        let event = match first.take() {
            Some(pcm) => Event::Microphone(pcm),
            None => tokio::select! {
                pcm = microphone(&mut host.socket) => packet(pcm?, host.rate)?,
                Some(pcm) = speech.recv(), if translating => Event::Playback(pcm),
                result = &mut process, if translating => Event::ProviderFinished(result),
                _ = control.tick() => Event::CheckMode,
            },
        };
        if matches!(
            event,
            Event::CheckMode | Event::Playback(_) | Event::ProviderFinished(_)
        ) {
            let next = host.preferences.current().await?;
            if next != *active {
                // Drop the old provider future and queued synthesis before announcing the new route.
                return Ok(Some(next));
            }
        }
        match event {
            Event::Microphone(pcm) if translating => input
                .try_send(pcm)
                .map_err(|_| anyhow::anyhow!("audio input queue is full"))?,
            Event::Microphone(pcm) => host.play(&resampler.convert(pcm, host.rate)).await?,
            Event::Playback(event) => host.speech(event).await?,
            Event::Closed => return Ok(None),
            Event::ProviderFinished(result) => {
                return host.finish_provider(active, speech, result).await;
            }
            Event::CheckMode => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Router, extract::WebSocketUpgrade, routing::get};
    use futures_util::{SinkExt, StreamExt};
    use std::sync::{Arc, Mutex};
    use tokio::sync::Notify;
    use tokio_tungstenite::{connect_async, tungstenite::Message as ClientMessage};

    #[test]
    fn local_socket_shutdown_does_not_replace_a_provider_error() {
        let reset = axum::Error::new(WebSocketError::Protocol(
            ProtocolError::ResetWithoutClosingHandshake,
        ));
        let malformed = axum::Error::new(WebSocketError::Protocol(ProtocolError::InvalidOpcode(9)));
        assert!(local_session_closed(&reset));
        assert!(!local_session_closed(&malformed));
    }

    #[test]
    fn resampling_has_no_drift_at_packet_boundaries() {
        for rate in [8_000, 16_000, 44_100, 48_000, 65_535] {
            let pcm: Vec<_> = (0..rate).flat_map(|i| (i as i16).to_le_bytes()).collect();
            let whole = Resampler::default().convert(pcm.clone(), rate);
            assert_eq!(whole.len(), 2 * 48_000);
            let mut converter = Resampler::default();
            let split: Vec<_> = pcm
                .chunks(38)
                .flat_map(|chunk| converter.convert(chunk.to_owned(), rate))
                .collect();
            assert_eq!(split, whole);
            if rate == 48_000 {
                assert_eq!(pcm, whole);
            }
        }
        let ramp = Resampler::default().convert(vec![0, 0, 30, 0], 16_000);
        assert_eq!(ramp, [0, 0, 0, 0, 0, 0, 0, 0, 10, 0, 20, 0]);
    }

    type Client = tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >;

    fn save(path: &Path, native: &str, outgoing: &str, incoming: &str) {
        let value =
            serde_json::json!({ "native": native, "outgoing": outgoing, "incoming": incoming });
        let temp = path.with_extension("part");
        std::fs::write(&temp, value.to_string()).unwrap();
        std::fs::rename(temp, path).unwrap();
    }

    async fn send(client: &mut Client, value: u8) {
        client
            .send(ClientMessage::binary(output_frame(0, &[value, 0])))
            .await
            .unwrap();
    }

    async fn expect_mode(client: &mut Client, direct: bool) {
        let flag = serde_json::json!({"type":"outgoing_mode", "direct":direct});
        assert_eq!(
            client.next().await.unwrap().unwrap(),
            ClientMessage::text(flag.to_string())
        );
    }

    async fn expect_audio(client: &mut Client, seq: u32, value: u8) {
        assert_eq!(
            client.next().await.unwrap().unwrap().into_data(),
            output_frame(seq, &[value, 0])
        );
    }

    #[tokio::test]
    async fn header_negotiates_chunked_audio_and_legacy_receives_one_complete_frame() {
        use tokio_tungstenite::tungstenite::client::IntoClientRequest;

        for streaming in [true, false] {
            let ready = Arc::new(Notify::new());
            let finish = Arc::new(Notify::new());
            let handler = {
                let (ready, finish) = (ready.clone(), finish.clone());
                move |headers: axum::http::HeaderMap, upgrade: WebSocketUpgrade| async move {
                    upgrade.on_upgrade(move |socket| async move {
                        let file = std::env::temp_dir()
                            .join(format!("bridge-stream-test-{}.json", std::process::id()));
                        let preferences = Preferences {
                            path: &file,
                            outgoing: true,
                            fallback: "en",
                        };
                        run(
                            socket,
                            preferences,
                            Delivery::from_headers(&headers),
                            |_, _, mut input, output| {
                                let (ready, finish) = (&ready, &finish);
                                async move {
                                    let _first = input.recv().await.unwrap();
                                    output.send(Speech::Start).await?;
                                    output.send(Speech::Pcm(vec![1, 2])).await?;
                                    ready.notify_one();
                                    finish.notified().await;
                                    output.send(Speech::Pcm(vec![3, 4])).await?;
                                    output.send(Speech::End).await?;
                                    Ok(())
                                }
                            },
                        )
                        .await
                        .unwrap();
                    })
                }
            };
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let mut request = format!("ws://{}", listener.local_addr().unwrap())
                .into_client_request()
                .unwrap();
            if streaming {
                request
                    .headers_mut()
                    .insert("X-Voice-Bridge-Audio", "stream-v1".parse().unwrap());
            }
            let task = tokio::spawn(async move {
                axum::serve(listener, Router::new().route("/", get(handler)))
                    .await
                    .unwrap()
            });
            let (mut client, _) = connect_async(request).await.unwrap();
            let marker = |phase| {
                ClientMessage::text(
                    serde_json::json!({"type":"translated_audio","phase":phase}).to_string(),
                )
            };
            timeout(Duration::from_secs(5), async {
                send(&mut client, 1).await;
                expect_mode(&mut client, false).await;
                ready.notified().await;
                if streaming {
                    assert_eq!(client.next().await.unwrap().unwrap(), marker("start"));
                    assert_eq!(
                        client.next().await.unwrap().unwrap().into_data(),
                        output_frame(0, &[1, 2])
                    );
                    finish.notify_one();
                    assert_eq!(
                        client.next().await.unwrap().unwrap().into_data(),
                        output_frame(1, &[3, 4])
                    );
                    assert_eq!(client.next().await.unwrap().unwrap(), marker("end"));
                } else {
                    assert!(
                        timeout(Duration::from_millis(25), client.next())
                            .await
                            .is_err()
                    );
                    finish.notify_one();
                    assert_eq!(
                        client.next().await.unwrap().unwrap().into_data(),
                        output_frame(0, &[1, 2, 3, 4])
                    );
                }
            })
            .await
            .expect("negotiated audio stalled");
            task.abort();
        }
    }

    #[tokio::test]
    async fn both_websockets_stay_open_and_restart_only_the_affected_translation() {
        let path = std::env::temp_dir().join(format!("bridge-live-{}.json", std::process::id()));
        save(&path, "es", "es", "de");
        let starts = Arc::new(Mutex::new(Vec::new()));
        let heard = Arc::new(Mutex::new(Vec::new()));
        let waiting = Arc::new(Notify::new());
        let release = Arc::new(Notify::new());
        let server = {
            let (path, starts, heard, waiting, release) = (
                path.clone(),
                starts.clone(),
                heard.clone(),
                waiting.clone(),
                release.clone(),
            );
            move |axum::extract::OriginalUri(uri): axum::extract::OriginalUri,
                  upgrade: WebSocketUpgrade| async move {
                upgrade.on_upgrade(move |socket| async move {
                    let outgoing = uri.path() == "/ws/audio";
                    let preferences = Preferences {
                        path: &path,
                        outgoing,
                        fallback: if outgoing { "ja" } else { "nl" },
                    };
                    run(
                        socket,
                        preferences,
                        Delivery::Whole(Vec::new()),
                        |languages, _, mut mic, output| {
                            let (starts, heard, waiting, release) =
                                (&starts, &heard, &waiting, &release);
                            async move {
                                starts.lock().unwrap().push((
                                    outgoing,
                                    languages.source,
                                    languages.target,
                                ));
                                while let Some(pcm) = mic.recv().await {
                                    heard.lock().unwrap().push(pcm[0]);
                                    if pcm[0] == 7 {
                                        waiting.notify_one();
                                        release.notified().await;
                                    }
                                    output.send(Speech::Start).await?;
                                    output.send(Speech::Pcm(vec![pcm[0] + 100, 0])).await?;
                                    output.send(Speech::End).await?;
                                }
                                Ok(())
                            }
                        },
                    )
                    .await
                    .unwrap();
                })
            }
        };
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let task = tokio::spawn(async move {
            axum::serve(
                listener,
                Router::new().route("/ws/{direction}", get(server)),
            )
            .await
            .unwrap()
        });
        let (mut out, _) = connect_async(format!("ws://{addr}/ws/audio"))
            .await
            .unwrap();
        let (mut incoming, _) = connect_async(format!("ws://{addr}/ws/listen"))
            .await
            .unwrap();
        timeout(Duration::from_secs(8), async {
            send(&mut out, 1).await;
            expect_mode(&mut out, true).await;
            expect_audio(&mut out, 0, 1).await;
            assert!(starts.lock().unwrap().is_empty());

            send(&mut incoming, 2).await;
            expect_mode(&mut incoming, false).await;
            expect_audio(&mut incoming, 0, 102).await;

            save(&path, "es", "fr", "de");
            expect_mode(&mut out, false).await;
            send(&mut out, 3).await;
            expect_audio(&mut out, 1, 103).await;

            save(&path, "it", "fr", "de");
            expect_mode(&mut out, false).await;
            send(&mut out, 4).await;
            expect_audio(&mut out, 2, 104).await;

            save(&path, "it", "de", "de");
            expect_mode(&mut out, false).await;
            send(&mut out, 6).await;
            expect_audio(&mut out, 3, 106).await;

            save(&path, "it", "de", "pt");
            expect_mode(&mut incoming, false).await;
            send(&mut incoming, 5).await;
            expect_audio(&mut incoming, 1, 105).await;

            send(&mut out, 7).await;
            waiting.notified().await;
            save(&path, "it", "it", "pt");
            release.notify_one();
            expect_mode(&mut out, true).await;
            send(&mut out, 8).await;
            expect_audio(&mut out, 4, 8).await;

            save(&path, "it", "en", "pt");
            expect_mode(&mut out, false).await;
            send(&mut out, 9).await;
            expect_audio(&mut out, 5, 109).await;
            out.close(None).await.unwrap();
            incoming.close(None).await.unwrap();
        })
        .await
        .expect("language change stalled an open WebSocket");
        let sessions = starts.lock().unwrap().clone();
        assert_eq!(
            sessions,
            [
                (false, None, "de".into()),
                (true, Some("es".into()), "fr".into()),
                (true, Some("it".into()), "fr".into()),
                (true, Some("it".into()), "de".into()),
                (false, None, "pt".into()),
                (true, Some("it".into()), "en".into()),
            ]
        );
        assert_eq!(*heard.lock().unwrap(), [2, 3, 4, 6, 5, 7, 9]);
        task.abort();
        std::fs::remove_file(path).unwrap();
    }

    #[tokio::test]
    async fn absent_preferences_keep_autodetection_and_each_environment_default() {
        let path = std::env::temp_dir().join(format!("bridge-absent-{}.json", std::process::id()));
        for (outgoing, fallback) in [(true, "ja"), (false, "nl")] {
            let prefs = Preferences {
                path: &path,
                outgoing,
                fallback,
            };
            assert_eq!(
                prefs.current().await.unwrap(),
                Route::Translate(Translation {
                    source: None,
                    target: fallback.into(),
                    original_when_same: !outgoing,
                })
            );
        }
    }

    #[tokio::test]
    async fn incomplete_unsupported_or_unreadable_preferences_never_select_direct() {
        let path = std::env::temp_dir().join(format!("bridge-invalid-{}.json", std::process::id()));
        let prefs = Preferences {
            path: &path,
            outgoing: true,
            fallback: "en",
        };
        for bytes in [
            b"not json".as_slice(),
            br#"{"native":"es","outgoing":"en"}"#,
            br#"{"native":"es","outgoing":"es","incoming":"unknown"}"#,
        ] {
            std::fs::write(&path, bytes).unwrap();
            assert!(prefs.current().await.is_err());
        }
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(prefs.current().await.is_err());
        std::fs::remove_dir(path).unwrap();
    }

    #[test]
    fn windows_pcm_roundtrip_and_invalid_frames() {
        let frame = output_frame(5, &[4, 0, 3, 0]);
        assert_eq!(&frame[..4], &5u32.to_le_bytes());
        assert_eq!(input_frame(&frame).unwrap(), (48000, vec![4, 0, 3, 0]));
        assert!(input_frame(&frame[..16]).is_err());
        assert!(input_frame(&frame[..17]).is_err());
        let mut stereo = frame;
        stereo[6] = 2;
        assert!(input_frame(&stereo).is_err());
    }
}
