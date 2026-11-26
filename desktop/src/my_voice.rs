use crate::host::Project;
use crate::languages::OPTIONS;
use crate::recording::{MAX_DURATION, Recording};
use crate::voices::{self, Voice};
use crate::{App, Event, refresh_icon_button, theme};
use eframe::egui;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tempfile::NamedTempFile;

enum ReferenceAudio {
    File(PathBuf),
    Recorded(NamedTempFile),
}

impl ReferenceAudio {
    fn path(&self) -> &Path {
        match self {
            Self::File(path) => path,
            Self::Recorded(file) => file.path(),
        }
    }
}

#[derive(Default)]
pub(super) struct MyVoice {
    catalog: Vec<Voice>,
    requested_catalog: bool,
    catalog_loading: bool,
    catalog_generation: u64,
    catalog_status: String,
    saved: Option<String>,
    selected: Option<String>,
    name: String,
    audio: Option<ReferenceAudio>,
    reading_language: Option<String>,
    recording: Option<Recording>,
    pub(super) status: String,
}

impl MyVoice {
    pub(super) fn load_selection(&mut self, project: &Project) {
        match project.saved_voice() {
            Ok(id) => {
                self.saved = id.clone();
                self.selected = id;
            }
            Err(error) => self.status = error,
        }
    }

    pub(super) fn clear_catalog(&mut self) {
        self.catalog_generation += 1;
        self.catalog.clear();
        self.requested_catalog = false;
        self.catalog_loading = false;
        self.catalog_status.clear();
    }

    pub(super) fn begin_catalog_request(&mut self) -> u64 {
        self.requested_catalog = true;
        self.catalog_loading = true;
        self.catalog_status = "Loading voices…".into();
        self.catalog_generation
    }

    pub(super) fn is_recording(&self) -> bool {
        self.recording.is_some()
    }

    pub(super) fn receive_list(&mut self, generation: u64, result: Result<Vec<Voice>, String>) {
        if generation != self.catalog_generation {
            return;
        }
        self.catalog_loading = false;
        match result {
            Ok(mut list) => {
                list.sort_by_cached_key(|voice| voice.name.to_lowercase());
                self.catalog = list;
                self.catalog_status = if self.catalog.is_empty() {
                    "This Soniox project has no cloned voices yet.".into()
                } else if self.selected.is_some() && self.selected_voice().is_none() {
                    "The saved clone isn't in this project. Select another voice or use the engine default.".into()
                } else {
                    String::new()
                };
            }
            Err(error) => self.catalog_status = error,
        }
    }

    pub(super) fn receive_clone(&mut self, result: Result<Voice, String>) {
        match result {
            Ok(voice) => {
                self.audio = None;
                self.name.clear();
                self.selected = Some(voice.id.clone());
                self.status = if voice.is_ready() {
                    "Voice created. Choose Use voice to apply it.".into()
                } else {
                    "Voice created. Refresh to check whether it's ready.".into()
                };
                self.catalog.retain(|other| other.id != voice.id);
                self.catalog.insert(0, voice);
            }
            Err(error) => self.status = error,
        }
    }

    fn selected_voice(&self) -> Option<&Voice> {
        let id = self.selected.as_deref()?;
        self.catalog.iter().find(|voice| voice.id == id)
    }

    fn apply_selection(&mut self, project: &Project) {
        match project.store_voice(self.selected.as_deref()) {
            Ok(()) => {
                self.saved.clone_from(&self.selected);
                self.status = "Voice selected for the next audio session.".into();
            }
            Err(error) => self.status = error,
        }
    }

    fn selection_status(&self) -> String {
        match (self.selected_voice(), &self.selected) {
            (Some(voice), _) if self.saved == self.selected => {
                format!("{} · In use", voice.status())
            }
            (Some(voice), _) => voice.status().into(),
            (None, Some(_)) => "Saved for the next audio session.".into(),
            (None, None) => "Uses the voice configured in the engine.".into(),
        }
    }
}

impl App {
    fn refresh_voices(&mut self, ctx: &egui::Context) {
        let Some(project) = self.project.clone() else {
            return;
        };
        let generation = self.my_voice.begin_catalog_request();
        self.dispatch(ctx, move || {
            Event::Voices(
                generation,
                project.read_key().and_then(|key| voices::list(&key)),
            )
        });
    }

    pub(super) fn clone_voice_panel(&mut self, ui: &mut egui::Ui) {
        if self.my_voice.reading_language.is_some() {
            self.recording_ui(ui);
        } else {
            ui.label(egui::RichText::new("Clone voice").size(20.).strong());
            let ready = self.project.is_some() && self.saved_key.is_some();
            if !ready {
                theme::hint(ui, "Save a project API key to clone a voice.");
            }
            ui.add_space(6.);
            ui.add_enabled_ui(ready && !self.busy, |ui| self.clone_voice_ui(ui));
        }
        if !self.my_voice.status.is_empty() {
            theme::divider(ui);
            theme::hint(ui, &self.my_voice.status);
        }
    }

    pub(super) fn outgoing_voice_ui(&mut self, ui: &mut egui::Ui) {
        let ready = self.project.is_some() && self.saved_key.is_some();
        ui.add_enabled_ui(ready && !self.busy, |ui| {
            if ui.is_enabled() && !self.my_voice.requested_catalog {
                self.refresh_voices(ui.ctx());
            }
            self.voice_selection_ui(ui);
        });
        if !self.my_voice.catalog_status.is_empty() {
            theme::hint(ui, &self.my_voice.catalog_status);
        }
    }

    fn voice_selection_ui(&mut self, ui: &mut egui::Ui) {
        let title = ui.label("Outgoing voice");
        let model = &mut self.my_voice;
        let selected = match (&model.selected, model.selected_voice()) {
            (_, Some(voice)) => voice.name.as_str(),
            (Some(_), None) => "Saved clone",
            (None, None) => "Engine default",
        }
        .to_owned();
        let refresh = ui
            .horizontal(|ui| {
                let width = ui.available_width()
                    - ui.spacing().interact_size.y
                    - ui.spacing().item_spacing.x;
                egui::ComboBox::from_id_salt("cloned-voices")
                    .selected_text(selected)
                    .truncate()
                    .width(width)
                    .show_ui(ui, |ui| {
                        ui.selectable_value(&mut model.selected, None, "Engine default");
                        for voice in &model.catalog {
                            ui.selectable_value(
                                &mut model.selected,
                                Some(voice.id.clone()),
                                format!("{} · {}", voice.name, voice.status()),
                            );
                        }
                    })
                    .response
                    .labelled_by(title.id);
                refresh_icon_button(
                    ui,
                    ui.is_enabled() && !model.catalog_loading,
                    "Refresh voices",
                )
                .clicked()
            })
            .inner;
        if refresh {
            self.refresh_voices(ui.ctx());
        }
        self.voice_selection_status_ui(ui);
    }

    fn voice_selection_status_ui(&mut self, ui: &mut egui::Ui) {
        let model = &mut self.my_voice;
        ui.horizontal_wrapped(|ui| {
            theme::hint(ui, &model.selection_status());
            if model.saved != model.selected
                && (model.selected.is_none() || model.selected_voice().is_some_and(Voice::is_ready))
                && ui.button("Use voice").clicked()
                && let Some(project) = &self.project
            {
                model.apply_selection(project);
            }
        });
    }

    fn clone_voice_ui(&mut self, ui: &mut egui::Ui) {
        let label = ui.label("New voice name");
        ui.add(theme::text_field(
            ui,
            egui::TextEdit::singleline(&mut self.my_voice.name)
                .desired_width(f32::INFINITY)
                .char_limit(128),
        ))
        .labelled_by(label.id);
        let has_name = !self.my_voice.name.trim().is_empty();
        ui.add_space(4.);
        ui.horizontal_wrapped(|ui| {
            if ui
                .add_enabled(
                    has_name && !self.audio_in_use(),
                    egui::Button::new("Record sample"),
                )
                .on_disabled_hover_text(if has_name {
                    "Stop the active audio session before recording."
                } else {
                    "Enter a voice name before recording."
                })
                .clicked()
            {
                self.my_voice.reading_language = Some(self.languages.native.clone());
                self.my_voice.status.clear();
            }
            if ui.button("Choose audio…").clicked() {
                match voices::pick_recording() {
                    Ok(Some(file)) => {
                        self.my_voice.audio = Some(ReferenceAudio::File(file));
                        self.my_voice.status.clear();
                    }
                    Ok(None) => (),
                    Err(error) => self.my_voice.status = error,
                }
            }
        });
        let source = match self.my_voice.audio.as_ref() {
            Some(ReferenceAudio::File(file)) => file
                .file_name()
                .map(|name| name.to_string_lossy())
                .unwrap_or_default(),
            Some(ReferenceAudio::Recorded(_)) => "Microphone recording ready to upload".into(),
            None if self.audio_in_use() => {
                "Stop the active audio session to record, or choose an audio file.".into()
            }
            None => "Use a clean sample of your own voice.".into(),
        };
        theme::hint(ui, source.as_ref());
        ui.add_space(6.);
        ui.add_enabled_ui(!self.my_voice.catalog_loading, |ui| {
            let ready = self.my_voice.audio.is_some() && has_name;
            if theme::primary(ui, ready, "Clone voice").clicked() {
                self.upload_voice(ui.ctx());
            }
        });
        theme::hint(ui, "Uploads the sample to Soniox.");
    }

    fn upload_voice(&mut self, ctx: &egui::Context) {
        if let Some(audio) = &self.my_voice.audio {
            let file = audio.path().to_owned();
            let name = self.my_voice.name.trim().to_owned();
            self.my_voice.status = "Uploading your sample to Soniox…".into();
            self.work(ctx, move |project| {
                Event::Clone(
                    project
                        .read_key()
                        .and_then(|key| voices::create(&key, &name, &file)),
                )
            });
        }
    }

    fn recording_ui(&mut self, ui: &mut egui::Ui) {
        let model = &mut self.my_voice;
        let language = model
            .reading_language
            .as_mut()
            .expect("recording view has a language");
        let active = model.recording.is_some();
        ui.heading("Record your voice");
        ui.add_space(4.);
        ui.horizontal_wrapped(|ui| {
            let label = ui.label("Reading language");
            let name = OPTIONS
                .iter()
                .find(|(code, _)| *code == language)
                .map(|(_, name)| *name)
                .unwrap_or("English");
            ui.add_enabled_ui(!active, |ui| {
                egui::ComboBox::from_id_salt("reading-language")
                    .selected_text(name)
                    .show_ui(ui, |ui| {
                        for &(value, label) in OPTIONS {
                            ui.selectable_value(language, value.into(), label);
                        }
                    })
                    .response
                    .labelled_by(label.id);
            });
        });
        ui.add_space(8.);
        theme::hint(
            ui,
            "Read the sample aloud or speak naturally in a quiet room.",
        );
        egui::Frame::new()
            .fill(theme::SURFACE)
            .stroke(egui::Stroke::new(1., theme::BORDER))
            .corner_radius(5.)
            .inner_margin(egui::Margin::same(12))
            .show(ui, |ui| {
                ui.set_min_width(ui.available_width());
                ui.label(egui::RichText::new(reading_sample(language)).size(16.));
            });
        ui.add_space(12.);
        self.recording_controls(ui);
    }

    fn recording_controls(&mut self, ui: &mut egui::Ui) {
        let can_start = !self.busy && !self.audio_in_use();
        let model = &mut self.my_voice;
        ui.horizontal_wrapped(|ui| {
            if ui.link("Cancel").clicked() {
                model.recording = None;
                model.reading_language = None;
                model.status.clear();
                return;
            }
            if let Some(recording) = &model.recording {
                ui.ctx().request_repaint_after(Duration::from_millis(250));
                let elapsed = recording.elapsed();
                let seconds = elapsed.as_secs();
                ui.label(format!("Recording · {}:{:02}", seconds / 60, seconds % 60));
                if ui.button("Stop recording").clicked() || elapsed >= MAX_DURATION {
                    let recording = model.recording.take().expect("active recording");
                    match recording.finish() {
                        Ok(file) => {
                            model.audio = Some(ReferenceAudio::Recorded(file));
                            model.reading_language = None;
                            model.status.clear();
                        }
                        Err(error) => model.status = error,
                    }
                }
            } else if theme::primary(ui, can_start, "Start recording")
                .on_disabled_hover_text("Stop the active audio session before recording.")
                .clicked()
            {
                let device =
                    (!self.selection.input.is_empty()).then_some(self.selection.input.as_str());
                match Recording::start(device) {
                    Ok(recording) => {
                        model.recording = Some(recording);
                        model.status.clear();
                    }
                    Err(error) => model.status = error,
                }
            }
        });
    }
}

fn reading_sample(language: &str) -> &'static str {
    match language {
        "es" => {
            "Hoy salí temprano a caminar por el barrio. Pasé por la panadería, saludé a una vecina y me quedé un rato en la plaza. Hacía fresco, pero el sol ya empezaba a calentar."
        }
        "fr" => {
            "Ce matin, je suis sorti me promener dans le quartier. Je suis passé devant la boulangerie et je me suis arrêté un moment sur la place. Il faisait frais, mais le soleil commençait à réchauffer l'air."
        }
        "de" => {
            "Heute Morgen war ich früh im Viertel spazieren. Ich ging an der Bäckerei vorbei und blieb kurz auf dem Platz stehen. Es war noch kühl, aber die Sonne wurde schon wärmer."
        }
        "it" => {
            "Stamattina sono uscito presto a fare una passeggiata nel quartiere. Sono passato davanti al panificio e mi sono fermato un po' in piazza. Faceva fresco, ma il sole cominciava a scaldare."
        }
        "pt" => {
            "Hoje saí cedo para caminhar pelo bairro. Passei pela padaria, cumprimentei uma vizinha e fiquei um tempo na praça. Estava fresco, mas o sol já começava a esquentar."
        }
        _ => {
            "I went for a walk around the neighborhood this morning. I passed the bakery, said hello to a neighbor, and spent a few minutes in the square. The air was cool, but the sun was starting to warm it up."
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_project_response_cannot_replace_the_current_voice_catalog() {
        let mut voice = MyVoice::default();
        let old = voice.begin_catalog_request();

        voice.clear_catalog();
        assert!(!voice.requested_catalog);
        let current = voice.begin_catalog_request();
        voice.receive_list(old, Err("Old project error".into()));
        assert!(voice.catalog_loading);
        assert_eq!(voice.catalog_status, "Loading voices…");

        let clone: Voice = serde_json::from_value(serde_json::json!({
            "id": "project-voice",
            "name": "Project voice",
            "models": [{"model": "tts-rt-v2", "status": "ready"}]
        }))
        .unwrap();
        voice.receive_list(current, Ok(vec![clone]));
        assert!(!voice.catalog_loading);
        assert!(voice.requested_catalog);
        assert!(voice.catalog_status.is_empty());
        assert_eq!(voice.catalog[0].name, "Project voice");
    }
}
