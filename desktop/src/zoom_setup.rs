use crate::host::{Cable, Device, Devices, Selection};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default)]
pub(super) struct Setup {
    pub(super) microphone: String,
    pub(super) headphones: String,
    pub(super) outgoing: String,
    pub(super) incoming: String,
}

fn setup_path(installed: bool) -> Result<PathBuf, String> {
    let file = if installed {
        "ZoomInstalled.json"
    } else {
        "Zoom.json"
    };
    std::env::var_os("LOCALAPPDATA")
        .map(|path| PathBuf::from(path).join("CodexVoiceBridge").join(file))
        .ok_or_else(|| "Could not locate Windows app settings.".into())
}

impl Setup {
    pub(super) fn load(installed: bool) -> Result<Option<Self>, String> {
        setup_path(installed).and_then(|path| match std::fs::File::open(path) {
            Ok(file) => serde_json::from_reader(file)
                .map_err(|_| {
                    "Choose your Zoom devices again. The saved setup is unreadable.".into()
                })
                .map(Some),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err("Could not read the saved Zoom devices.".into()),
        })
    }

    pub(super) fn choose_incoming(&mut self, devices: &Devices) -> bool {
        let Some(outgoing) = Cable::of(&self.outgoing) else {
            return false;
        };
        if let Some(second) = devices.outputs.iter().find(|device| {
            Cable::of(&device.name) != Some(outgoing) && is_playback_cable(device, devices)
        }) {
            self.incoming.clone_from(&second.name);
            return true;
        }
        false
    }

    pub(super) fn save(&self, installed: bool) -> Result<(), String> {
        let path = setup_path(installed)?;
        let directory = path
            .parent()
            .expect("Zoom settings have a parent directory");
        std::fs::create_dir_all(directory)
            .and_then(|()| {
                let mut file = tempfile::NamedTempFile::new_in(directory)?;
                serde_json::to_writer(file.as_file_mut(), self)?;
                file.persist(&path)?;
                Ok(())
            })
            .map_err(|_: std::io::Error| "Could not save the Zoom audio setup.".into())
    }

    pub(super) fn routes(&self, devices: &Devices) -> Option<(Selection, Option<Selection>)> {
        let microphone = devices.inputs.iter().find(|d| d.name == self.microphone)?;
        let headphones = devices.outputs.iter().find(|d| d.name == self.headphones)?;
        if Cable::of(&microphone.name).is_some() || Cable::of(&headphones.name).is_some() {
            return None;
        }
        let outgoing = devices.outputs.iter().find(|d| d.name == self.outgoing)?;
        let outgoing_cable = Cable::of(&outgoing.name)?;
        recording_end(devices, &outgoing.name)?;
        let outgoing = Selection {
            input: self.microphone.clone(),
            output: self.outgoing.clone(),
        };
        let incoming = if self.incoming.is_empty() {
            None
        } else {
            let cable = devices.outputs.iter().find(|d| d.name == self.incoming)?;
            if Cable::of(&cable.name)? == outgoing_cable {
                return None;
            }
            let recording = recording_end(devices, &cable.name)?;
            Some(Selection {
                input: recording.name.clone(),
                output: self.headphones.clone(),
            })
        };
        Some((outgoing, incoming))
    }
}

fn recording_end<'a>(devices: &'a Devices, playback: &str) -> Option<&'a Device> {
    let cable = Cable::of(playback)?;
    let mut matches = devices
        .inputs
        .iter()
        .filter(|input| Cable::of(&input.name) == Some(cable));
    let input = matches.next()?;
    matches.next().is_none().then_some(input)
}

fn is_playback_cable(device: &Device, devices: &Devices) -> bool {
    // The separate 16-channel pin is part of the same VB-CABLE circuit.
    device.name.split_whitespace().nth(1) == Some("Input")
        && recording_end(devices, &device.name).is_some()
}

pub(super) fn playback_cables(devices: &Devices) -> impl Iterator<Item = &Device> {
    devices
        .outputs
        .iter()
        .filter(|device| is_playback_cable(device, devices))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zoom_setup_maps_only_independent_cables_and_allows_original_audio() {
        let device = |name: &str| Device {
            name: name.into(),
            sample_rate: Some(48_000),
            is_default: false,
        };
        let devices = Devices {
            inputs: ["Razer microphone", "CABLE Output", "CABLE-A Output"]
                .map(device)
                .into(),
            outputs: [
                "Razer headphones",
                "CABLE In 16ch",
                "CABLE Input",
                "CABLE-A Input",
            ]
            .map(device)
            .into(),
        };
        let mut setup = Setup {
            microphone: "Razer microphone".into(),
            headphones: "Razer headphones".into(),
            outgoing: "CABLE Input".into(),
            incoming: "CABLE-A Input".into(),
        };
        let (out, incoming) = setup.routes(&devices).unwrap();
        assert_eq!(out.input, "Razer microphone");
        assert_eq!(out.output, "CABLE Input");
        let incoming = incoming.unwrap();
        assert_eq!(incoming.input, "CABLE-A Output");
        assert_eq!(incoming.output, "Razer headphones");
        assert_eq!(
            recording_end(&devices, &out.output).unwrap().name,
            "CABLE Output"
        );

        setup.incoming = "CABLE In 16ch".into();
        assert!(setup.routes(&devices).is_none());
        setup.incoming.clear();
        assert!(setup.routes(&devices).unwrap().1.is_none());
        assert!(setup.choose_incoming(&devices));
        assert_eq!(setup.incoming, "CABLE-A Input");
    }
}
