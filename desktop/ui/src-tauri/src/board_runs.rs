use serde::Deserialize;
use std::collections::{HashMap, VecDeque};
use std::future::Future;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

const CANCELED: &str = "The Whiteboard request was canceled.";
const MAX_ACTIVE: usize = 8;
const MAX_EARLY_CANCELLATIONS: usize = 128;
const EARLY_CANCEL_TTL: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, Deserialize, Eq, Hash, PartialEq)]
#[serde(try_from = "String")]
pub(super) struct RunId([u8; 36]);

impl TryFrom<String> for RunId {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let id: [u8; 36] = value
            .into_bytes()
            .try_into()
            .map_err(|_| "Invalid board run ID.")?;
        if id.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(byte),
        }) {
            Ok(Self(id))
        } else {
            Err("Invalid board run ID.")
        }
    }
}

#[derive(Default)]
pub(super) struct BoardRuns(Mutex<State>);

#[derive(Default)]
struct State {
    active: HashMap<RunId, Box<dyn Fn() + Send>>,
    early_cancellations: VecDeque<(RunId, Instant)>,
}

impl BoardRuns {
    fn state(&self) -> MutexGuard<'_, State> {
        let mut state = self.0.lock().expect("board run state is available");
        while state
            .early_cancellations
            .front()
            .is_some_and(|(_, canceled_at)| canceled_at.elapsed() >= EARLY_CANCEL_TTL)
        {
            state.early_cancellations.pop_front();
        }
        state
    }

    pub(super) async fn run<T: Send + 'static>(
        &self,
        id: RunId,
        work: impl Future<Output = Result<T, String>> + Send + 'static,
    ) -> Result<T, String> {
        let task = {
            let mut state = self.state();
            if state
                .early_cancellations
                .iter()
                .any(|(canceled, _)| *canceled == id)
            {
                return Err(CANCELED.into());
            }
            if state.active.contains_key(&id) {
                return Err("This Whiteboard request is already running.".into());
            }
            if state.active.len() >= MAX_ACTIVE {
                return Err("Too many Whiteboard requests are running.".into());
            }
            let task = tauri::async_runtime::spawn(work);
            let abort = task.inner().abort_handle();
            state.active.insert(id, Box::new(move || abort.abort()));
            task
        };
        let _active = ActiveRun { runs: self, id };
        task.await.map_err(|error| {
            if matches!(error, tauri::Error::JoinError(error) if error.is_cancelled()) {
                CANCELED.to_owned()
            } else {
                "The Whiteboard request was interrupted.".into()
            }
        })?
    }

    pub(super) fn cancel(&self, id: RunId) {
        let mut state = self.state();
        if let Some(abort) = state.active.get(&id) {
            abort();
        }
        // IPC dispatch can process cancel before the matching request starts.
        if state
            .early_cancellations
            .iter()
            .all(|(canceled, _)| *canceled != id)
        {
            if state.early_cancellations.len() == MAX_EARLY_CANCELLATIONS {
                state.early_cancellations.pop_front();
            }
            state.early_cancellations.push_back((id, Instant::now()));
        }
    }
}

struct ActiveRun<'a> {
    runs: &'a BoardRuns,
    id: RunId,
}

impl Drop for ActiveRun<'_> {
    fn drop(&mut self) {
        let task = self.runs.state().active.remove(&self.id);
        if let Some(abort) = task {
            abort();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancel_received_before_start_prevents_submission() {
        let runs = BoardRuns::default();
        let id = RunId::try_from("c0ffee00-0000-4000-8000-000000000001".to_owned()).unwrap();
        runs.cancel(id);
        let result: Result<(), _> = tauri::async_runtime::block_on(runs.run(id, async {
            panic!("canceled request must not start");
        }));
        assert_eq!(result, Err(CANCELED.into()));
        assert!(runs.state().active.is_empty());
    }
}
