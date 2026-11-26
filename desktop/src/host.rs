use crate::health;
use crate::languages::Languages;
use crate::voice_id::{FILE_NAME, is_voice_id};
use serde::{Deserialize, Serialize};
use std::env;
use std::io::{self, Read, Write};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, GetLastError};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
    SetInformationJobObject,
};
use windows_sys::Win32::System::Threading::CreateMutexW;

#[derive(Clone)]
pub struct Project {
    root: PathBuf,
    pilot: PathBuf,
    bundled_engine: Option<PathBuf>,
    installed: bool,
}

#[derive(Default, Deserialize, Serialize)]
pub struct Devices {
    pub inputs: Vec<Device>,
    pub outputs: Vec<Device>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Device {
    pub name: String,
    pub sample_rate: Option<u32>,
    #[serde(default)]
    pub is_default: bool,
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct Selection {
    pub input: String,
    pub output: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cable(&'static str);

impl Cable {
    pub fn of(name: &str) -> Option<Self> {
        let mut words = name.split_ascii_whitespace();
        let cable = words.next()?;
        let side = words.next()?;
        if !["Input", "Output", "In", "Out"]
            .iter()
            .any(|word| side.eq_ignore_ascii_case(word))
        {
            return None;
        }
        ["CABLE", "CABLE-A", "CABLE-B", "CABLE-C", "CABLE-D"]
            .into_iter()
            .find(|label| cable.eq_ignore_ascii_case(label))
            .map(Self)
    }

    fn reserve(self) -> Result<OwnedHandle, String> {
        let name: Vec<u16> = format!("Local\\CodexVoiceBridge-{}", self.0)
            .encode_utf16()
            .chain([0])
            .collect();
        // The CLI bridge uses the same named mutex while its cable route is running.
        unsafe {
            let raw = CreateMutexW(std::ptr::null(), 0, name.as_ptr());
            if raw.is_null() {
                return Err(format!("Could not reserve {} for Zoom audio.", self.0));
            }
            let already_reserved = GetLastError() == ERROR_ALREADY_EXISTS;
            let reservation = OwnedHandle::from_raw_handle(raw);
            if already_reserved {
                return Err(format!(
                    "{} is already in use by another audio route.",
                    self.0
                ));
            }
            Ok(reservation)
        }
    }
}

impl Devices {
    fn check_route(&self, selection: &Selection) -> Result<(), String> {
        let input = exact_device(&self.inputs, &selection.input)?;
        let output = exact_device(&self.outputs, &selection.output)?;
        if !input
            .sample_rate
            .is_some_and(|rate| (8000..=65535).contains(&rate))
        {
            return Err(format!(
                "Set {} to 48,000 Hz in Windows audio settings.",
                input.name
            ));
        }
        if output.sample_rate != Some(48000) {
            return Err(format!(
                "Set {} to 48,000 Hz in Windows audio settings.",
                output.name
            ));
        }
        Ok(())
    }

    fn zoom_cables(
        &self,
        outgoing: &Selection,
        incoming: Option<&Selection>,
    ) -> Result<(Cable, Option<Cable>), String> {
        self.check_route(outgoing)?;
        if Cable::of(&outgoing.input).is_some() {
            return Err("Choose a physical microphone for your voice.".into());
        }
        let send = Cable::of(&outgoing.output)
            .ok_or("Choose a VB-CABLE playback device for your voice.")?;
        if !self
            .inputs
            .iter()
            .any(|device| Cable::of(&device.name) == Some(send))
        {
            return Err(
                "Windows could not find the Zoom microphone end of your voice cable.".into(),
            );
        }
        let Some(incoming) = incoming else {
            return Ok((send, None));
        };
        self.check_route(incoming)?;
        if Cable::of(&incoming.output).is_some() {
            return Err("Choose physical headphones for translated meeting audio.".into());
        }
        let listen = Cable::of(&incoming.input)
            .ok_or("Choose a second VB-CABLE device for meeting audio.")?;
        if send == listen {
            return Err("Your voice and meeting audio need different virtual cables.".into());
        }
        if !self
            .outputs
            .iter()
            .any(|device| Cable::of(&device.name) == Some(listen))
        {
            return Err(
                "Windows could not find the Zoom speaker end of the meeting audio cable.".into(),
            );
        }
        Ok((send, Some(listen)))
    }
}

fn exact_device<'a>(devices: &'a [Device], name: &str) -> Result<&'a Device, String> {
    let mut matches = devices
        .iter()
        .filter(|device| device.name.eq_ignore_ascii_case(name));
    let selected = matches.next().ok_or_else(|| {
        format!("Audio device not found: {name}. Refresh devices and choose it again.")
    })?;
    let lower = name.to_lowercase();
    let first = devices
        .iter()
        .find(|device| device.name.to_lowercase().contains(&lower));
    if matches.next().is_some() || !first.is_some_and(|device| std::ptr::eq(device, selected)) {
        return Err(format!(
            "Windows cannot identify {name} unambiguously. Rename it in Windows audio settings."
        ));
    }
    Ok(selected)
}

fn quiet(executable: &Path) -> Command {
    let mut command = Command::new(executable);
    command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

fn script(path: &Path) -> Command {
    let powershell =
        PathBuf::from(env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into()))
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let mut cmd = quiet(&powershell);
    cmd.args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
    ])
    .arg(path);
    cmd
}

impl Project {
    pub fn locate() -> Result<Self, String> {
        let exe = env::current_exe().map_err(|e| e.to_string())?;
        Self::from_executable(&exe)
    }

    fn from_executable(exe: &Path) -> Result<Self, String> {
        let has_scripts = |root: &Path| {
            root.join("scripts/set-key.ps1").is_file()
                && root.join("scripts/start-audio.ps1").is_file()
        };
        if let Some(bin) = exe.parent().filter(|dir| {
            dir.file_name()
                .is_some_and(|name| name.eq_ignore_ascii_case("bin"))
        }) {
            let root = bin
                .parent()
                .filter(|root| has_scripts(root))
                .ok_or("The app installation is incomplete. Run Setup again.")?;
            let engine = bin.join("soniox-bridge.exe");
            let pilot = bin.join("zoom-host-bridge.exe");
            if !engine.is_file() || !pilot.is_file() {
                return Err("The app installation is incomplete. Run Setup again.".into());
            }
            let docker_project = match std::fs::read_to_string(root.join("DockerProject.txt")) {
                Ok(path) => {
                    let path = PathBuf::from(path.trim());
                    if !path.is_absolute()
                        || !path.join("compose.yaml").is_file()
                        || !has_scripts(&path)
                    {
                        return Err("The configured Docker project moved. Run Setup with the new project path.".into());
                    }
                    Some(path)
                }
                Err(error) if error.kind() == io::ErrorKind::NotFound => None,
                Err(_) => return Err("Could not read the installed engine configuration.".into()),
            };
            let bundled_engine = docker_project.is_none().then_some(engine);
            return Ok(Self {
                root: docker_project.unwrap_or_else(|| root.to_owned()),
                pilot,
                bundled_engine,
                installed: true,
            });
        }
        let root = match env::var_os("SONIOX_BRIDGE_ROOT") {
            Some(path) => Some(PathBuf::from(path)).filter(|p| p.is_absolute() && has_scripts(p)),
            None => exe.ancestors().find(|p| has_scripts(p)).map(Path::to_owned),
        }.ok_or("Could not find the project scripts. Set SONIOX_BRIDGE_ROOT to the project folder and reopen the app.")?;
        let pilot = env::var_os("SONIOX_AUDIO_HOST")
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                root.join("../codex-zoom/apps/host-bridge/target/debug/zoom-host-bridge.exe")
            });
        Ok(Self {
            root,
            pilot,
            bundled_engine: None,
            installed: false,
        })
    }

    pub fn is_native(&self) -> bool {
        self.bundled_engine.is_some()
    }

    pub fn is_installed(&self) -> bool {
        self.installed
    }

    fn settings_dir(&self) -> PathBuf {
        let legacy = self.root.join(".secrets");
        if !self.is_native() {
            return legacy;
        }
        let Some(local) = env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
        else {
            return legacy;
        };
        let native = local.join("CodexVoiceBridge/native-settings");
        if !native.exists() && legacy.is_dir() {
            legacy
        } else {
            native
        }
    }

    pub fn engine_language_defaults(&self) -> Option<Languages> {
        if self.is_native() {
            return None;
        }
        health::Endpoint::DOCKER.read().ok()?.language_defaults()
    }

    pub fn saved_key_label(&self) -> io::Result<Option<String>> {
        let mut file = match std::fs::File::open(self.settings_dir().join("soniox.key")) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            result => result?,
        };
        let length = file.metadata()?.len();
        if length == 0 {
            return Ok(None);
        }
        let count = if length >= 32 {
            12
        } else if length >= 8 {
            4
        } else {
            0
        };
        let mut prefix = vec![0; count];
        file.read_exact(&mut prefix)?;
        let mut label = String::new();
        if prefix.iter().all(u8::is_ascii_graphic) {
            label.extend(prefix.into_iter().map(char::from));
        }
        label.push_str("••••");
        Ok(Some(label))
    }

    pub fn saved_languages(&self) -> Result<Option<Languages>, String> {
        let file = match std::fs::File::open(self.settings_dir().join("languages.json")) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("Could not read the saved languages.".into()),
        };
        let languages: Languages = serde_json::from_reader(file).map_err(
            |_| "Could not read language settings. Select the languages again in Preview.",
        )?;
        languages.validate()?;
        Ok(Some(languages))
    }

    pub fn read_key(&self) -> Result<String, String> {
        let file = std::fs::File::open(self.settings_dir().join("soniox.key"))
            .map_err(|_| "Save a Soniox API key in Settings before managing voices.")?;
        let mut value = String::new();
        file.take(4097)
            .read_to_string(&mut value)
            .map_err(|_| "Could not read the API key. Save it again in Settings.")?;
        if value.len() > 4096
            || value.trim().is_empty()
            || value.trim().chars().any(char::is_whitespace)
        {
            return Err("Save a valid Soniox API key in Settings.".into());
        }
        Ok(value.trim().to_owned())
    }

    pub fn saved_voice(&self) -> Result<Option<String>, String> {
        let file = match std::fs::File::open(self.settings_dir().join(FILE_NAME)) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("Could not read the selected voice.".into()),
        };
        let mut voice = String::new();
        file.take(128)
            .read_to_string(&mut voice)
            .map_err(|_| "Could not read the selected voice.")?;
        let voice = voice.trim();
        if !is_voice_id(voice) {
            return Err("The saved voice ID is invalid. Select a voice and apply it again.".into());
        }
        Ok(Some(voice.to_owned()))
    }

    pub fn store_voice(&self, selection: Option<&str>) -> Result<(), String> {
        let result = match selection {
            Some(id) if is_voice_id(id) => {
                self.write_preference(FILE_NAME, |file| file.write_all(id.as_bytes()))
            }
            Some(_) => return Err("Choose a valid voice from the list.".into()),
            None => match std::fs::remove_file(self.settings_dir().join(FILE_NAME)) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
                other => other,
            },
        };
        result
            .map_err(|_| "Could not apply the voice. Check the project folder permissions.".into())
    }

    pub fn store_languages(&self, languages: &Languages) -> Result<(), String> {
        languages.validate()?;
        self.write_preference("languages.json", |file| {
            Ok(serde_json::to_writer(file, languages)?)
        })
        .map_err(|_| "Could not save languages. Check the project folder permissions.".into())
    }

    fn write_preference(
        &self,
        name: &str,
        write: impl FnOnce(&mut std::fs::File) -> io::Result<()>,
    ) -> io::Result<()> {
        let directory = self.settings_dir();
        std::fs::create_dir_all(&directory)?;
        let mut temp = tempfile::NamedTempFile::new_in(&directory)?;
        write(temp.as_file_mut())?;
        temp.as_file().sync_all()?;
        temp.persist(directory.join(name))?;
        Ok(())
    }

    pub fn saved_preview(&self) -> Selection {
        env::var_os("LOCALAPPDATA")
            .and_then(|dir| {
                std::fs::read(PathBuf::from(dir).join("CodexVoiceBridge/Preview.json")).ok()
            })
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub fn devices(&self) -> Result<Devices, String> {
        let result = quiet(&self.pilot).stdout(Stdio::piped()).arg("--list-devices").output()
            .map_err(|_| "Could not open the audio host. Set SONIOX_AUDIO_HOST to zoom-host-bridge.exe and reopen the app.")?;
        if !result.status.success() {
            return Err(
                "Windows could not list audio devices. Reconnect your headset and refresh.".into(),
            );
        }
        serde_json::from_slice(&result.stdout)
            .map_err(|_| "The audio host returned an unreadable device list.".into())
    }

    pub fn prepare(&self, selection: &Selection) -> Result<PreparedPreview, String> {
        // Keep exact-name and sample-rate validation shared with the CLI.
        let result = script(&self.root.join("scripts/start-audio.ps1"))
            .args(["-Mode", "Preview", "-CheckOnly", "-Remember", "-BridgePath"])
            .arg(&self.pilot)
            .arg("-InputDevice")
            .arg(&selection.input)
            .arg("-OutputDevice")
            .arg(&selection.output)
            .stderr(Stdio::piped())
            .output()
            .map_err(|_| "Could not run the Windows audio checks.")?;
        if result.status.success() {
            let (engine, health) = self.engine(false)?;
            return Ok(PreparedPreview {
                engine,
                baseline: health.outgoing_error_count,
            });
        }
        let stderr = String::from_utf8_lossy(&result.stderr);
        let message = stderr
            .lines()
            .map(str::trim)
            .take_while(|line| {
                !line.starts_with("At ") && !line.starts_with("En ") && !line.starts_with('+')
            })
            .collect::<Vec<_>>()
            .join(" ");
        Err(if message.is_empty() {
            "The audio checks failed. Verify the devices and Settings.".into()
        } else {
            message
        })
    }

    pub fn store_key(&self, value: &str) -> Result<(), String> {
        self.write_key(value, false)
    }

    pub fn remove_key(&self) -> Result<(), String> {
        match std::fs::remove_file(self.settings_dir().join("soniox.key")) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Could not remove the saved Soniox project API key.".into()),
        }
    }

    pub fn store_billing_key(&self, value: &str) -> Result<(), String> {
        self.write_key(value, true)
    }

    fn write_key(&self, value: &str, billing: bool) -> Result<(), String> {
        if value.is_empty() || value.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err("Enter a single-line API key without spaces.".into());
        }
        let mut command = script(&self.root.join("scripts/set-key.ps1"));
        if billing {
            command.arg("-BalanceKey");
        } else if self.settings_dir() != self.root.join(".secrets") {
            command.arg("-NativeSettings");
        }
        let mut writer = command
            .arg("-FromStdin")
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|_| "Could not open the private key writer.")?;
        let written = writer
            .stdin
            .take()
            .expect("piped stdin")
            .write_all(value.as_bytes());
        let status = writer.wait();
        if written.is_err() || !status.is_ok_and(|s| s.success()) {
            return Err("Could not save the key. Check that your Windows account can write to the settings folder.".into());
        }
        Ok(())
    }

    pub fn start(&self, selection: &Selection, prepared: PreparedPreview) -> io::Result<Preview> {
        let audio = self.start_audio(selection, false, prepared.engine.endpoint)?;
        Ok(Preview {
            audio,
            monitor: health::Monitor::start(prepared.engine.endpoint, prepared.baseline),
            engine: prepared.engine,
        })
    }

    pub fn start_zoom(
        &self,
        outgoing: &Selection,
        incoming: Option<&Selection>,
    ) -> Result<ZoomSession, String> {
        let (send, listen) = self.devices()?.zoom_cables(outgoing, incoming)?;
        let voice_cable = send.reserve()?;
        let meeting_cable = listen.map(Cable::reserve).transpose()?;
        let (engine, ready) = self.engine(true)?;
        let baseline = ready.zoom_baseline(incoming.is_some())?;
        let mut outgoing = self
            .start_audio(outgoing, false, engine.endpoint)
            .map_err(|error| format!("Could not start your microphone: {error}"))?;
        let mut incoming = incoming
            .map(|selection| {
                self.start_audio(selection, true, engine.endpoint)
                    .map_err(|error| format!("Could not start meeting audio: {error}"))
            })
            .transpose()?;

        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            let current = engine.endpoint.read()?;
            if let Some(error) = current
                .new_failure(baseline)
                .or_else(|| zoom_host_error(&mut outgoing, &mut incoming))
            {
                return Err(error);
            }
            if current.routes_connected(incoming.is_some()) {
                return Ok(ZoomSession {
                    outgoing,
                    incoming,
                    monitor: health::Monitor::watch(engine.endpoint, baseline),
                    engine,
                    _voice_cable: voice_cable,
                    _meeting_cable: meeting_cable,
                });
            }
            if Instant::now() >= deadline {
                return Err("The audio host could not connect to the local engine. Check the devices and try again.".into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    fn engine(&self, start_docker: bool) -> Result<(EngineSession, health::Health), String> {
        if let Some(executable) = &self.bundled_engine {
            return self.start_bundled_engine(executable);
        }
        let endpoint = health::Endpoint::DOCKER;
        let ready = match endpoint.read() {
            Err(error) if start_docker && error == health::OFFLINE => self.start_docker()?,
            result => result?,
        };
        Ok((
            EngineSession {
                endpoint,
                process: None,
            },
            ready,
        ))
    }

    fn start_bundled_engine(
        &self,
        executable: &Path,
    ) -> Result<(EngineSession, health::Health), String> {
        let mut process = AudioProcess::spawn(
            quiet(executable)
                .current_dir(&self.root)
                .arg("--local")
                .arg(self.settings_dir()),
        )
        .map_err(|_| "Could not start the bundled audio engine. Run Setup again.")?;
        let endpoint = health::Endpoint::native(process.child.id());
        let deadline = Instant::now() + Duration::from_secs(4);
        loop {
            if process.stopped() {
                return Err("The bundled audio engine stopped. Close other copies of Soniox Voice Bridge and press Start.".into());
            }
            match endpoint.read() {
                Ok(ready) => {
                    return Ok((
                        EngineSession {
                            endpoint,
                            process: Some(process),
                        },
                        ready,
                    ));
                }
                Err(error) if error == health::NATIVE_OFFLINE && Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(50))
                }
                Err(error) => return Err(error),
            }
        }
    }

    fn start_docker(&self) -> Result<health::Health, String> {
        let docker = env::var_os("ProgramW6432")
            .or_else(|| env::var_os("ProgramFiles"))
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .ok_or("Open Docker Desktop and try again.")?
            .join("Docker/Docker/resources/bin/docker.exe");
        let mut process = AudioProcess::spawn(quiet(&docker).current_dir(&self.root).args([
            "--context",
            "desktop-linux",
            "compose",
            "start",
            "--wait",
            "--wait-timeout",
            "20",
            "engine",
        ]))
        .map_err(|_| "Open Docker Desktop and try again.")?;
        let deadline = Instant::now() + Duration::from_secs(25);
        loop {
            match process.child.try_wait() {
                Ok(Some(status)) if status.success() => return health::Endpoint::DOCKER.read(),
                Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(100)),
                _ => return Err("Could not start the local engine. Open Docker Desktop and check that the Voice Bridge container is available.".into()),
            }
        }
    }

    fn start_audio(
        &self,
        selection: &Selection,
        incoming: bool,
        endpoint: health::Endpoint,
    ) -> io::Result<AudioProcess> {
        let route = if incoming { "listen" } else { "audio" };
        let engine = format!("ws://127.0.0.1:{}/ws/{route}", endpoint.port());
        AudioProcess::spawn(
            quiet(&self.pilot)
                .args([
                    "--headless",
                    "--engine",
                    &engine,
                    "--control-host",
                    "127.0.0.1",
                    "--control-port",
                    "0",
                    "--input",
                ])
                .arg(&selection.input)
                .arg("--output")
                .arg(&selection.output),
        )
    }
}

struct AudioProcess {
    child: Child,
    _job: OwnedHandle,
}

struct EngineSession {
    endpoint: health::Endpoint,
    process: Option<AudioProcess>,
}

impl EngineSession {
    fn error(&mut self) -> Option<String> {
        self.process
            .as_mut()
            .is_some_and(AudioProcess::stopped)
            .then(|| "The bundled audio engine stopped. Press Start to try again.".into())
    }
}

impl AudioProcess {
    fn spawn(command: &mut Command) -> io::Result<Self> {
        let mut child = command.spawn()?;
        match job_for(&child) {
            Ok(job) => Ok(Self { child, _job: job }),
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                Err(e)
            }
        }
    }

    fn stopped(&mut self) -> bool {
        !matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for AudioProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

// Windows ends capture even when the desktop process is forcibly closed.
fn job_for(child: &Child) -> io::Result<OwnedHandle> {
    unsafe {
        let raw = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(raw);
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            std::ptr::from_ref(&info).cast(),
            size_of_val(&info) as u32,
        ) == 0
            || AssignProcessToJobObject(raw, child.as_raw_handle()) == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(job)
    }
}

pub struct PreparedPreview {
    engine: EngineSession,
    baseline: u64,
}

pub struct Preview {
    audio: AudioProcess,
    monitor: health::Monitor,
    engine: EngineSession,
}

impl Preview {
    pub fn error(&mut self) -> Option<String> {
        self.monitor
            .error()
            .or_else(|| self.engine.error())
            .or_else(|| {
                self.audio.stopped().then(|| {
                    "The audio host stopped. Check that both devices are connected, then try again."
                        .into()
                })
            })
    }
}

pub struct ZoomSession {
    outgoing: AudioProcess,
    incoming: Option<AudioProcess>,
    monitor: health::Monitor,
    engine: EngineSession,
    _voice_cable: OwnedHandle,
    _meeting_cable: Option<OwnedHandle>,
}

impl ZoomSession {
    pub fn error(&mut self) -> Option<String> {
        self.monitor
            .error()
            .or_else(|| self.engine.error())
            .or_else(|| zoom_host_error(&mut self.outgoing, &mut self.incoming))
    }
}

fn zoom_host_error(
    outgoing: &mut AudioProcess,
    incoming: &mut Option<AudioProcess>,
) -> Option<String> {
    if outgoing.stopped() {
        Some("Your microphone stopped. Reconnect it and press Start.".into())
    } else if incoming.as_mut().is_some_and(AudioProcess::stopped) {
        Some(
            "Meeting audio stopped. Check the virtual cable and headphones, then press Start."
                .into(),
        )
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn bundled_layout_requires_both_local_executables() {
        let root = tempfile::tempdir().unwrap();
        let scripts = root.path().join("scripts");
        let bin = root.path().join("bin");
        fs::create_dir(&scripts).unwrap();
        fs::create_dir(&bin).unwrap();
        for script in ["set-key.ps1", "start-audio.ps1"] {
            fs::write(scripts.join(script), []).unwrap();
        }
        let gui = bin.join("soniox-desktop.exe");
        assert!(Project::from_executable(&gui).is_err());
        for executable in ["soniox-bridge.exe", "zoom-host-bridge.exe"] {
            fs::write(bin.join(executable), []).unwrap();
        }
        let project = Project::from_executable(&gui).unwrap();
        assert!(project.is_native());
        assert_eq!(project.pilot, bin.join("zoom-host-bridge.exe"));
        let docker = tempfile::tempdir().unwrap();
        fs::create_dir(docker.path().join("scripts")).unwrap();
        for path in [
            "compose.yaml",
            "scripts/set-key.ps1",
            "scripts/start-audio.ps1",
        ] {
            fs::write(docker.path().join(path), []).unwrap();
        }
        fs::write(
            root.path().join("DockerProject.txt"),
            docker.path().to_str().unwrap(),
        )
        .unwrap();
        let project = Project::from_executable(&gui).unwrap();
        assert!(project.is_installed() && !project.is_native());
        assert_eq!(project.root, docker.path());
        assert_eq!(project.pilot, bin.join("zoom-host-bridge.exe"));
    }

    #[test]
    fn zoom_requires_exact_devices_and_distinct_virtual_cables() {
        let device = |name: &str| Device {
            name: name.into(),
            sample_rate: Some(48000),
            is_default: false,
        };
        let mut devices = Devices {
            inputs: vec![
                device("Desk Microphone"),
                device("CABLE Output"),
                device("CABLE-A Output"),
            ],
            outputs: vec![
                device("CABLE Input"),
                device("CABLE In 16ch"),
                device("CABLE-A Input"),
                device("USB Headphones"),
            ],
        };
        let mut outgoing = Selection {
            input: "Desk Microphone".into(),
            output: "CABLE In 16ch".into(),
        };
        let mut incoming = Selection {
            input: "CABLE-A Output".into(),
            output: "USB Headphones".into(),
        };
        assert_eq!(
            devices.zoom_cables(&outgoing, Some(&incoming)),
            Ok((Cable("CABLE"), Some(Cable("CABLE-A"))))
        );
        incoming.input = "CABLE Output".into();
        assert!(
            devices
                .zoom_cables(&outgoing, Some(&incoming))
                .unwrap_err()
                .contains("different virtual cables")
        );
        assert_eq!(
            devices.zoom_cables(&outgoing, None),
            Ok((Cable("CABLE"), None))
        );
        outgoing.input = "Desk".into();
        assert!(
            devices
                .zoom_cables(&outgoing, None)
                .unwrap_err()
                .contains("not found")
        );
        outgoing.input = "Desk Microphone".into();
        devices.inputs.insert(0, device("Other Desk Microphone"));
        assert!(
            devices
                .zoom_cables(&outgoing, None)
                .unwrap_err()
                .contains("unambiguously")
        );
        devices.inputs.remove(0);
        devices.outputs[1].sample_rate = Some(44100);
        assert!(
            devices
                .zoom_cables(&outgoing, None)
                .unwrap_err()
                .contains("48,000 Hz")
        );
    }

    #[test]
    fn bridge_cable_reservation_is_exclusive_and_released_on_drop() {
        let cable = Cable("test-reservation");
        let first = cable.reserve().unwrap();
        assert!(cable.reserve().unwrap_err().contains("already in use"));
        drop(first);
        assert!(cable.reserve().is_ok());
    }

    #[test]
    fn selected_clone_can_be_changed_and_cleared() {
        let temp = tempfile::tempdir().unwrap();
        let project = Project {
            root: temp.path().into(),
            pilot: PathBuf::new(),
            bundled_engine: None,
            installed: false,
        };
        let clone = "11111111-1111-4111-8111-111111111111";
        assert_eq!(project.saved_voice().unwrap(), None);
        project.store_voice(Some(clone)).unwrap();
        assert!(project.store_voice(Some("not a voice ID")).is_err());
        assert_eq!(project.saved_voice().unwrap().as_deref(), Some(clone));
        project.store_voice(None).unwrap();
        assert_eq!(project.saved_voice().unwrap(), None);
    }

    #[test]
    fn closing_job_stops_its_child() {
        let powershell = PathBuf::from(env::var_os("SystemRoot").unwrap())
            .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let mut child = quiet(&powershell)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Start-Sleep -Seconds 8",
            ])
            .spawn()
            .unwrap();
        let job = job_for(&child).unwrap();
        assert!(child.try_wait().unwrap().is_none());
        let stopped = std::time::Instant::now();
        drop(job);
        child.wait().unwrap();
        assert!(stopped.elapsed() < std::time::Duration::from_secs(4));
    }

    #[test]
    fn private_writer_rotates_fixture_key_and_preserves_it_on_bad_input() {
        let temp = tempfile::tempdir().unwrap();
        let scripts = temp.path().join("scripts");
        fs::create_dir(&scripts).unwrap();
        fs::write(
            scripts.join("set-key.ps1"),
            include_bytes!("../../scripts/set-key.ps1"),
        )
        .unwrap();
        let project = Project {
            root: temp.path().into(),
            pilot: PathBuf::new(),
            bundled_engine: None,
            installed: false,
        };
        let stored = temp.path().join(".secrets/soniox.key");
        assert_eq!(project.saved_key_label().unwrap(), None);
        project.store_key("synthetic-one").unwrap();
        assert_eq!(fs::read(&stored).unwrap(), b"synthetic-one");
        assert_eq!(
            project.saved_key_label().unwrap().as_deref(),
            Some("synt••••")
        );
        project.store_key("synthetic-long-key-7392").unwrap();
        assert!(project.store_key("invalid\ninput").is_err());
        assert_eq!(
            project.saved_key_label().unwrap().as_deref(),
            Some("synt••••")
        );
        assert_eq!(fs::read(&stored).unwrap(), b"synthetic-long-key-7392");
        let other = stored.with_file_name("languages.json");
        fs::write(&other, b"fixture").unwrap();
        project.remove_key().unwrap();
        project.remove_key().unwrap();
        assert_eq!(project.saved_key_label().unwrap(), None);
        assert_eq!(fs::read(other).unwrap(), b"fixture");
    }

    #[test]
    fn language_settings_survive_restart_and_invalid_replacement() {
        let temp = tempfile::tempdir().unwrap();
        let project = Project {
            root: temp.path().into(),
            pilot: PathBuf::new(),
            bundled_engine: None,
            installed: false,
        };
        assert!(project.saved_languages().unwrap().is_none());
        let mut settings = Languages::default();
        project.store_languages(&settings).unwrap();
        settings.native.clone_from(&settings.outgoing);
        project.store_languages(&settings).unwrap();
        assert_eq!(project.saved_languages().unwrap(), Some(settings.clone()));
        settings.outgoing = "fr".into();
        project.store_languages(&settings).unwrap();
        let invalid = Languages {
            outgoing: "unsupported".into(),
            ..settings.clone()
        };
        assert!(project.store_languages(&invalid).is_err());
        assert_eq!(project.saved_languages().unwrap(), Some(settings));
    }
}
