use serde::Deserialize;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::time::Duration;

pub const OFFLINE: &str = "The local engine is offline. Open Docker Desktop and try again.";
pub const NATIVE_OFFLINE: &str = "The local engine did not respond. Press Start to try again.";

#[derive(Clone, Copy)]
pub struct Endpoint {
    port: u16,
    expected_pid: Option<u32>,
}

impl Endpoint {
    pub const DOCKER: Self = Self {
        port: 18765,
        expected_pid: None,
    };

    pub fn native(pid: u32) -> Self {
        Self {
            port: 18766,
            expected_pid: Some(pid),
        }
    }

    pub fn port(self) -> u16 {
        self.port
    }

    pub fn read(self) -> Result<Health, String> {
        read(self)
    }
}

#[derive(Deserialize)]
pub struct Health {
    service: String,
    pid: Option<u32>,
    key_configured: bool,
    pub outgoing_error_count: u64,
    outgoing_error: Option<String>,
    incoming_error_count: Option<u64>,
    incoming_error: Option<String>,
    outgoing_active: Option<bool>,
    incoming_active: Option<bool>,
    default_outgoing_language: Option<String>,
    default_incoming_language: Option<String>,
}

fn read(endpoint: Endpoint) -> Result<Health, String> {
    let offline = |_| {
        if endpoint.expected_pid.is_some() {
            NATIVE_OFFLINE
        } else {
            OFFLINE
        }
        .to_owned()
    };
    let timeout = Duration::from_secs(3);
    let addr = SocketAddr::from(([127, 0, 0, 1], endpoint.port));
    let mut socket = TcpStream::connect_timeout(&addr, timeout).map_err(offline)?;
    socket.set_read_timeout(Some(timeout)).map_err(offline)?;
    socket.set_write_timeout(Some(timeout)).map_err(offline)?;
    socket
        .write_all(b"GET /health HTTP/1.0\r\nHost: localhost\r\nConnection: close\r\n\r\n")
        .map_err(offline)?;
    let mut response = String::new();
    socket
        .take(16384)
        .read_to_string(&mut response)
        .map_err(offline)?;
    let (headers, body) = response
        .split_once("\r\n\r\n")
        .ok_or("The local engine returned an incomplete health check.")?;
    if headers.split_whitespace().nth(1) != Some("200") {
        return Err("The local engine failed its health check.".into());
    }
    let health: Health = serde_json::from_str(body)
        .map_err(|_| "The local engine returned an unreadable health check.")?;
    if health.service != "soniox-bridge"
        || endpoint
            .expected_pid
            .is_some_and(|pid| health.pid != Some(pid))
    {
        return Err("Another service is using the engine port.".into());
    }
    if !health.key_configured {
        return Err("Save a Soniox API key in Settings before starting audio.".into());
    }
    Ok(health)
}

impl Health {
    pub fn language_defaults(self) -> Option<crate::languages::Languages> {
        Some(crate::languages::Languages {
            outgoing: self.default_outgoing_language?,
            incoming: self.default_incoming_language?,
            ..Default::default()
        })
    }

    pub fn zoom_baseline(&self, incoming: bool) -> Result<Baseline, String> {
        if self.outgoing_active == Some(true) || (incoming && self.incoming_active == Some(true)) {
            return Err(
                "An audio session is already running. Stop it before starting Zoom.".into(),
            );
        }
        let incoming = if incoming {
            let update = "The local engine needs an update to translate participants.";
            self.incoming_active.ok_or(update)?;
            Some(self.incoming_error_count.ok_or(update)?)
        } else {
            None
        };
        Ok(Baseline {
            outgoing: self.outgoing_error_count,
            incoming,
        })
    }

    pub fn routes_connected(&self, incoming: bool) -> bool {
        self.outgoing_active.unwrap_or(true) && (!incoming || self.incoming_active == Some(true))
    }

    pub fn new_failure(&self, baseline: Baseline) -> Option<String> {
        changed(
            self.outgoing_error_count,
            baseline.outgoing,
            self.outgoing_error.as_deref(),
        )
        .or_else(|| {
            changed(
                self.incoming_error_count?,
                baseline.incoming?,
                self.incoming_error.as_deref(),
            )
            .map(|error| format!("Meeting audio. {error}"))
        })
    }
}

fn changed(current: u64, baseline: u64, description: Option<&str>) -> Option<String> {
    match current.cmp(&baseline) {
        std::cmp::Ordering::Less => {
            Some("The local engine restarted. Start a new audio session.".into())
        }
        std::cmp::Ordering::Greater => Some(
            description
                .unwrap_or("The translation session failed.")
                .into(),
        ),
        std::cmp::Ordering::Equal => None,
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Baseline {
    outgoing: u64,
    incoming: Option<u64>,
}

pub struct Monitor {
    // Dropping the session cancels its polling loop and discards any late response.
    _cancel: Sender<()>,
    errors: Receiver<String>,
}

impl Monitor {
    pub fn start(endpoint: Endpoint, baseline: u64) -> Self {
        Self::watch(
            endpoint,
            Baseline {
                outgoing: baseline,
                incoming: None,
            },
        )
    }

    pub fn watch(endpoint: Endpoint, baseline: Baseline) -> Self {
        let (cancel, stop) = mpsc::channel();
        let (report, errors) = mpsc::channel();
        std::thread::spawn(move || {
            while matches!(
                stop.recv_timeout(Duration::from_secs(2)),
                Err(RecvTimeoutError::Timeout)
            ) {
                let error = match endpoint.read() {
                    Ok(h) => h.new_failure(baseline),
                    Err(e) => Some(e),
                };
                if let Some(e) = error {
                    let _ = report.send(e);
                    break;
                }
            }
        });
        Self {
            _cancel: cancel,
            errors,
        }
    }
    pub fn error(&self) -> Option<String> {
        self.errors.try_recv().ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zoom_checks_only_requested_routes_and_supports_older_engines_for_outgoing() {
        let mut health: Health = serde_json::from_value(serde_json::json!({
            "service": "soniox-bridge", "key_configured": true, "outgoing_error_count": 0,
            "incoming_error": "a past failure"
        }))
        .unwrap();
        assert!(health.zoom_baseline(false).is_ok());
        assert!(health.routes_connected(false));
        assert!(health.zoom_baseline(true).is_err());

        health.outgoing_active = Some(false);
        health.incoming_active = Some(true);
        health.incoming_error_count = Some(1);
        assert!(health.zoom_baseline(false).is_ok());
        assert!(
            health
                .zoom_baseline(true)
                .unwrap_err()
                .contains("already running")
        );
        assert!(!health.routes_connected(true));
        health.outgoing_active = Some(true);
        assert!(health.routes_connected(true));
        assert!(health.zoom_baseline(false).is_err());
    }

    #[test]
    fn only_new_session_failures_stop_preview() {
        let health = Health {
            service: "soniox-bridge".into(),
            pid: None,
            key_configured: true,
            outgoing_error_count: 5,
            outgoing_error: Some("Insufficient credits.".into()),
            incoming_error_count: Some(7),
            incoming_error: Some("Could not transcribe.".into()),
            incoming_active: Some(false),
            outgoing_active: Some(false),
            default_outgoing_language: None,
            default_incoming_language: None,
        };
        let preview = |outgoing| Baseline {
            outgoing,
            incoming: None,
        };
        assert!(health.new_failure(preview(5)).is_none());
        assert_eq!(
            health.new_failure(preview(4)).as_deref(),
            Some("Insufficient credits.")
        );
        assert!(
            health
                .new_failure(preview(6))
                .unwrap()
                .contains("restarted")
        );
        assert!(
            health
                .new_failure(health.zoom_baseline(true).unwrap())
                .is_none()
        );
        assert_eq!(
            health
                .new_failure(Baseline {
                    outgoing: 5,
                    incoming: Some(6)
                })
                .as_deref(),
            Some("Meeting audio. Could not transcribe.")
        );
    }
}
