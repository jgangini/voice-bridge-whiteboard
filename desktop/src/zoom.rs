use crate::host::{Cable, Devices, Selection, ZoomSession};
use crate::languages::Languages;
use crate::zoom_setup::{Setup, playback_cables};
use crate::{App, Event, Tab, device_picker, language_picker, theme};
use eframe::egui;

#[derive(Default)]
pub(super) struct Zoom {
    setup: Setup,
    installed: bool,
    choose_duplex: bool,
    pub(super) session: Option<ZoomSession>,
    pub(super) status: String,
}

impl Zoom {
    pub(super) fn new(installed: bool) -> Self {
        let mut zoom = Self {
            installed,
            ..Self::default()
        };
        let saved = Setup::load(installed);
        match saved {
            Ok(Some(setup)) => zoom.setup = setup,
            Ok(None) => zoom.choose_duplex = installed,
            Err(error) => zoom.status = error,
        }
        zoom
    }

    pub(super) fn default_devices(&mut self, devices: &Devices, preview: &Selection) {
        for (selected, fallback, candidates) in [
            (&mut self.setup.microphone, &preview.input, &devices.inputs),
            (
                &mut self.setup.headphones,
                &preview.output,
                &devices.outputs,
            ),
        ] {
            if selected.is_empty() {
                if Cable::of(fallback).is_none() && !fallback.is_empty() {
                    selected.clone_from(fallback);
                } else if self.installed
                    && let Some(device) = candidates
                        .iter()
                        .find(|d| d.is_default && Cable::of(&d.name).is_none())
                {
                    selected.clone_from(&device.name);
                }
            }
        }
        if self.setup.outgoing.is_empty()
            && let Some(cable) = playback_cables(devices).next()
        {
            self.setup.outgoing.clone_from(&cable.name);
        }
        if self.choose_duplex && self.setup.choose_incoming(devices) {
            self.choose_duplex = false;
        }
    }

    pub(super) fn update_active_status(&mut self, languages: &Languages) {
        let outgoing = if languages.native == languages.outgoing {
            "Direct microphone"
        } else {
            "Translating your voice"
        };
        let incoming = if self.setup.incoming.is_empty() {
            "original meeting audio"
        } else {
            "translating meeting audio"
        };
        self.status = format!("{outgoing} · {incoming}.");
    }
}

fn cable_picker(
    ui: &mut egui::Ui,
    label: &str,
    selected: &mut String,
    empty: &str,
    choices: impl IntoIterator<Item = String>,
    allow_original: bool,
) {
    let label = ui.label(label).id;
    let display = |name: &str| {
        if allow_original {
            format!("Translate via {name}")
        } else {
            name.to_owned()
        }
    };
    egui::ComboBox::from_id_salt(label)
        .width(ui.available_width())
        .truncate()
        .selected_text(if selected.is_empty() {
            empty.to_owned()
        } else {
            display(selected)
        })
        .show_ui(ui, |ui| {
            if allow_original {
                ui.selectable_value(selected, String::new(), empty);
            }
            for name in choices {
                let text = display(&name);
                ui.selectable_value(selected, name, text);
            }
        })
        .response
        .labelled_by(label)
        .on_hover_text(selected.as_str());
}

impl App {
    pub(super) fn zoom_ui(&mut self, ui: &mut egui::Ui) {
        let enabled = !self.busy && !self.audio_in_use() && self.project.is_some();
        let languages_enabled = self.project.is_some() && !self.busy;
        let cables: Vec<_> = playback_cables(&self.devices)
            .map(|device| device.name.clone())
            .collect();
        ui.horizontal(|ui| {
            ui.heading(egui::RichText::new("Zoom audio").strong());
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                self.refresh_devices_button(ui, enabled);
            });
        });
        theme::hint(ui, "Set up voice and meeting audio.");
        ui.add_space(12.);
        ui.add_enabled_ui(enabled, |ui| self.zoom.setup.devices_ui(ui, &self.devices));
        let mut languages = self.languages.clone();
        self.zoom
            .setup
            .audio_routes_ui(ui, &cables, &mut languages, enabled, languages_enabled);
        self.update_languages(languages);
        ui.add_space(12.);
        self.zoom_start_stop_ui(ui, enabled);
    }

    pub(super) fn zoom_guide_ui(&self, ui: &mut egui::Ui) {
        ui.label(egui::RichText::new("Select in Zoom").size(20.).strong());
        theme::hint(ui, "Open the menu next to Audio.");
        ui.add_space(10.);
        let width = ui.available_width();
        ui.add(
            egui::Image::new(egui::include_image!("../assets/zoom-audio-menu.png"))
                .fit_to_exact_size(egui::vec2(width, width * (224. / 345.)))
                .alt_text("Example of the Zoom Audio menu with microphone and speaker options."),
        );
        if playback_cables(&self.devices).take(2).count() < 2 {
            ui.hyperlink_to(
                "Get a cable for both directions",
                "https://vb-audio.com/Cable/VirtualCables.htm",
            );
        }
    }

    fn zoom_start_stop_ui(&mut self, ui: &mut egui::Ui, enabled: bool) {
        if self.zoom.session.is_some() {
            if ui
                .add_sized(
                    theme::SESSION_BUTTON_SIZE,
                    egui::Button::new("Stop Zoom audio"),
                )
                .clicked()
            {
                self.zoom.session = None;
                self.zoom.status = "Zoom audio stopped.".into();
                if self.billing.has_key && !self.billing.loading {
                    self.refresh_balance(ui.ctx());
                }
            }
            return;
        }
        if self.saved_key.is_none() && self.project.is_some() && !self.busy {
            if theme::primary(ui, true, "Set API key in Settings").clicked() {
                self.tab = Tab::Settings;
            }
            return;
        }
        let routes = self.zoom.setup.routes(&self.devices);
        if theme::primary(ui, enabled && routes.is_some(), "Start Zoom")
            .on_hover_text("Start Voice Bridge audio for your Zoom meeting.")
            .on_disabled_hover_text(if self.preview.is_some() {
                "Stop Preview before starting Zoom."
            } else {
                "Select the connected audio devices above."
            })
            .clicked()
            && let Some((outgoing, incoming)) = routes
        {
            self.start_zoom(ui.ctx(), outgoing, incoming);
        }
    }

    fn start_zoom(
        &mut self,
        ctx: &egui::Context,
        outgoing: Selection,
        incoming: Option<Selection>,
    ) {
        if !self.languages_saved && !self.apply_languages(self.languages.clone()) {
            self.zoom.status.clone_from(&self.status);
            return;
        }
        let setup = self.zoom.setup.clone();
        let installed = self.zoom.installed;
        self.zoom.status = "Starting Zoom audio…".into();
        self.work(ctx, move |project| {
            let result = setup
                .save(installed)
                .and_then(|()| project.start_zoom(&outgoing, incoming.as_ref()));
            Event::ZoomStarted(result)
        });
    }
}

impl Setup {
    fn devices_ui(&mut self, ui: &mut egui::Ui, devices: &Devices) {
        ui.columns(2, |cols| {
            for (col, (label, devices, selection)) in cols.iter_mut().zip([
                ("Microphone", &devices.inputs, &mut self.microphone),
                ("Headphones", &devices.outputs, &mut self.headphones),
            ]) {
                let label = col.label(label).id;
                let devices: Vec<_> = devices
                    .iter()
                    .filter(|d| Cable::of(&d.name).is_none())
                    .cloned()
                    .collect();
                device_picker(col, label, col.available_width(), &devices, selection);
            }
        });
    }

    fn audio_routes_ui(
        &mut self,
        ui: &mut egui::Ui,
        cables: &[String],
        languages: &mut Languages,
        devices_enabled: bool,
        languages_enabled: bool,
    ) {
        let outgoing = Cable::of(&self.outgoing);
        ui.columns(2, |cols| {
            cols[0].add_enabled_ui(devices_enabled, |ui| {
                cable_picker(
                    ui,
                    "Meeting audio",
                    &mut self.incoming,
                    "Original audio",
                    cables
                        .iter()
                        .filter(|name| Cable::of(name) != outgoing)
                        .cloned(),
                    true,
                );
            });
            cols[1].add_enabled_ui(languages_enabled, |ui| {
                language_picker(ui, "Hear others in", &mut languages.incoming)
            });
        });
        theme::divider(ui);
        ui.columns(3, |cols| {
            cols[0].add_enabled_ui(languages_enabled, |ui| {
                language_picker(ui, "I speak", &mut languages.native)
            });
            cols[1].add_enabled_ui(languages_enabled, |ui| {
                language_picker(ui, "Translate my voice to", &mut languages.outgoing)
            });
            cols[2].add_enabled_ui(devices_enabled, |ui| {
                cable_picker(
                    ui,
                    "Send my voice via",
                    &mut self.outgoing,
                    "Choose a virtual cable",
                    cables.iter().cloned(),
                    false,
                );
            });
        });
        if !self.incoming.is_empty() && Cable::of(&self.incoming) == Cable::of(&self.outgoing) {
            self.incoming.clear();
            ui.ctx().request_repaint();
        }
    }
}
