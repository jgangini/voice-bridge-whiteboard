#![windows_subsystem = "windows"]

mod billing;
mod billing_key;
mod health;
mod host;
#[path = "../../src/languages.rs"]
mod languages;
mod my_voice;
mod recording;
mod theme;
#[path = "../../src/voice_id.rs"]
mod voice_id;
mod voices;
mod zoom;
mod zoom_setup;
use eframe::egui;
use host::{Device, Devices, PreparedPreview, Preview, Project, Selection};
use languages::{Languages, OPTIONS};
use std::sync::mpsc::{self, Receiver, Sender};
use std::time::Duration;

fn main() -> eframe::Result<()> {
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size(theme::WINDOW_SIZE)
            .with_resizable(false)
            .with_maximize_button(false),
        persist_window: false,
        ..Default::default()
    };
    eframe::run_native(
        "Soniox Voice Bridge",
        options,
        Box::new(|cc| Ok(Box::new(App::new(&cc.egui_ctx)))),
    )
}

#[derive(PartialEq)]
enum Tab {
    Preview,
    Zoom,
    Settings,
}

enum Event {
    Devices(Result<Devices, String>, Selection, Option<Languages>),
    Key(Result<(), String>),
    Prepared(Result<PreparedPreview, String>, Selection),
    ZoomStarted(Result<host::ZoomSession, String>),
    Voices(u64, Result<Vec<voices::Voice>, String>),
    Clone(Result<voices::Voice, String>),
    Balance(Result<voices::Balance, String>, bool),
}

struct App {
    project: Option<Project>,
    tab: Tab,
    devices: Devices,
    selection: Selection,
    key: String,
    saved_key: Option<String>,
    editing_key: bool,
    focus_key: bool,
    key_status: String,
    languages: Languages,
    languages_saved: bool,
    my_voice: my_voice::MyVoice,
    billing: billing::Billing,
    preview: Option<Preview>,
    zoom: zoom::Zoom,
    busy: bool,
    status: String,
    tx: Sender<Event>,
    rx: Receiver<Event>,
}

impl App {
    fn new(ctx: &egui::Context) -> Self {
        theme::apply(ctx);
        ctx.send_viewport_cmd(egui::ViewportCommand::SetTheme(egui::SystemTheme::Dark));
        egui_extras::install_image_loaders(ctx);
        let (tx, rx) = mpsc::channel();
        let project = Project::locate();
        let installed = project.as_ref().is_ok_and(Project::is_installed);
        let status = project.as_ref().err().cloned().unwrap_or_default();
        let key_status = status.clone();
        let mut app = Self {
            project: project.ok(),
            status,
            tx,
            rx,
            tab: if installed { Tab::Zoom } else { Tab::Preview },
            devices: Devices::default(),
            selection: Selection::default(),
            key: String::new(),
            saved_key: None,
            editing_key: false,
            focus_key: false,
            key_status,
            languages: Languages::default(),
            languages_saved: false,
            my_voice: Default::default(),
            billing: billing::Billing::new(),
            preview: None,
            zoom: zoom::Zoom::new(installed),
            busy: false,
        };
        app.load_saved_key();
        if let Some(project) = &app.project {
            app.my_voice.load_selection(project);
            match project.saved_languages() {
                Ok(Some(saved)) => {
                    app.languages = saved;
                    app.languages_saved = true;
                }
                Err(error) => app.key_status = error,
                Ok(None) => (),
            }
        }
        app.refresh(ctx);
        if app.billing.has_key {
            app.refresh_balance(ctx);
        }
        app
    }

    fn load_saved_key(&mut self) {
        if let Some(project) = &self.project {
            match project.saved_key_label() {
                Ok(label) => self.saved_key = label,
                Err(_) => {
                    self.key_status =
                        "Could not read the saved key. Check the file permissions.".into()
                }
            }
        }
    }

    fn work(&mut self, ctx: &egui::Context, task: impl FnOnce(Project) -> Event + Send + 'static) {
        let Some(project) = self.project.clone() else {
            return;
        };
        self.busy = true;
        self.dispatch(ctx, move || task(project));
    }

    fn dispatch(&self, ctx: &egui::Context, task: impl FnOnce() -> Event + Send + 'static) {
        let tx = self.tx.clone();
        let ctx = ctx.clone();
        std::thread::spawn(move || {
            let _ = tx.send(task());
            ctx.request_repaint();
        });
    }

    fn refresh(&mut self, ctx: &egui::Context) {
        if self.project.is_some() {
            if self.tab == Tab::Zoom {
                self.zoom.status = "Looking for audio devices…".into();
            } else {
                self.status = "Looking for audio devices…".into();
            }
        }
        let need_defaults = !self.languages_saved;
        self.work(ctx, move |p| {
            let defaults = need_defaults
                .then(|| p.engine_language_defaults())
                .flatten();
            Event::Devices(p.devices(), p.saved_preview(), defaults)
        });
    }

    fn update_devices(
        &mut self,
        result: Result<Devices, String>,
        saved: Selection,
        defaults: Option<Languages>,
    ) {
        if !self.languages_saved
            && let Some(defaults) = defaults
        {
            self.languages = defaults;
        }
        self.status.clear();
        match result {
            Ok(devices) => {
                for (selected, old, devices) in [
                    (&mut self.selection.input, saved.input, &devices.inputs),
                    (&mut self.selection.output, saved.output, &devices.outputs),
                ] {
                    if selected.is_empty() {
                        *selected = old;
                    }
                    if !devices.iter().any(|d| d.name == *selected) {
                        selected.clear();
                    }
                }
                self.zoom.default_devices(&devices, &self.selection);
                self.devices = devices;
                if self.devices.inputs.is_empty() || self.devices.outputs.is_empty() {
                    self.status =
                        "Connect a microphone and headphones, then refresh devices.".into();
                }
            }
            Err(message) => {
                self.devices = Devices::default();
                self.status = message;
            }
        }
    }

    fn receive(&mut self) {
        while let Ok(event) = self.rx.try_recv() {
            if !matches!(&event, Event::Balance(..) | Event::Voices(..)) {
                self.busy = false;
            }
            match event {
                Event::Devices(result, saved, defaults) => {
                    if self.tab == Tab::Zoom || self.zoom.status == "Looking for audio devices…" {
                        self.zoom.status = result.as_ref().err().cloned().unwrap_or_default();
                    }
                    self.update_devices(result, saved, defaults);
                }
                Event::Key(Ok(())) => {
                    self.editing_key = false;
                    self.key_status = "Key saved for the next audio session.".into();
                    self.load_saved_key();
                    self.my_voice.clear_catalog();
                }
                Event::Voices(generation, result) => self.my_voice.receive_list(generation, result),
                Event::Clone(result) => self.my_voice.receive_clone(result),
                Event::Balance(result, save_key) => self.billing.receive(result, save_key),
                Event::Key(Err(message)) => self.key_status = message,
                Event::ZoomStarted(Ok(session)) => {
                    self.zoom.session = Some(session);
                    self.zoom.update_active_status(&self.languages);
                }
                Event::ZoomStarted(Err(error)) => self.zoom.status = error,
                Event::Prepared(result, selection) => {
                    self.start_prepared_preview(result, &selection)
                }
            }
        }
        self.check_audio();
    }

    fn start_prepared_preview(
        &mut self,
        result: Result<PreparedPreview, String>,
        selection: &Selection,
    ) {
        let result = result.and_then(|prepared| {
            self.project
                .as_ref()
                .expect("project checked")
                .start(selection, prepared)
                .map_err(|e| format!("Could not start the audio host: {e}"))
        });
        match result {
            Ok(preview) => {
                self.preview = Some(preview);
                self.status = self.microphone_status().into();
            }
            Err(error) => self.status = error,
        }
    }

    fn check_audio(&mut self) {
        if let Some(error) = self.preview.as_mut().and_then(Preview::error) {
            self.preview = None;
            self.status = format!("Preview stopped. {error}");
        }
        if let Some(error) = self
            .zoom
            .session
            .as_mut()
            .and_then(host::ZoomSession::error)
        {
            self.zoom.session = None;
            self.zoom.status = format!("Zoom audio stopped. {error}");
        }
    }

    fn audio_in_use(&self) -> bool {
        self.preview.is_some() || self.zoom.session.is_some()
    }

    fn preview_devices_ui(&mut self, ui: &mut egui::Ui) {
        let enabled = !self.busy && !self.audio_in_use() && self.project.is_some();
        ui.horizontal(|ui| {
            ui.label(egui::RichText::new("Audio devices").size(20.).strong());
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                self.refresh_devices_button(ui, enabled);
            });
        });
        ui.add_space(10.);
        ui.add_enabled_ui(enabled, |ui| {
            let mic = ui.label("Microphone").id;
            device_picker(
                ui,
                mic,
                ui.available_width(),
                &self.devices.inputs,
                &mut self.selection.input,
            );
            ui.add_space(10.);
            let headphones = ui.label("Headphones").id;
            device_picker(
                ui,
                headphones,
                ui.available_width(),
                &self.devices.outputs,
                &mut self.selection.output,
            );
        });
    }

    fn refresh_devices_button(&mut self, ui: &mut egui::Ui, enabled: bool) {
        if refresh_icon_button(ui, enabled, "Refresh devices").clicked() {
            self.refresh(ui.ctx());
        }
    }

    fn preview_ui(&mut self, ui: &mut egui::Ui) {
        ui.heading(egui::RichText::new("Voice preview").strong());
        theme::hint(ui, "Hear your translated voice in your headphones.");
        ui.add_space(16.);
        ui.add_enabled_ui(self.project.is_some() && !self.busy, |ui| {
            self.languages_ui(ui);
        });
        ui.add_space(12.);
        self.preview_start_stop_ui(ui);
    }

    fn preview_start_stop_ui(&mut self, ui: &mut egui::Ui) {
        if self.preview.is_some() {
            if ui
                .add_sized(
                    theme::SESSION_BUTTON_SIZE,
                    egui::Button::new("Stop preview"),
                )
                .clicked()
            {
                self.preview = None;
                self.status = "Microphone stopped.".into();
                if self.billing.has_key && !self.billing.loading {
                    self.refresh_balance(ui.ctx());
                }
            }
        } else if self.saved_key.is_none() && !self.busy && self.project.is_some() {
            if theme::primary(ui, true, "Set API key in Settings").clicked() {
                self.tab = Tab::Settings;
            }
        } else if theme::primary(
            ui,
            self.project.is_some()
                && !self.busy
                && !self.audio_in_use()
                && !self.selection.input.is_empty()
                && !self.selection.output.is_empty(),
            "Start preview",
        )
        .on_disabled_hover_text(self.zoom.session.as_ref().map_or(
            "Select the connected audio devices above.",
            |_| "Stop Zoom audio before starting Preview.",
        ))
        .clicked()
        {
            if !self.languages_saved && !self.apply_languages(self.languages.clone()) {
                return;
            }
            let selection = self.selection.clone();
            self.status = "Checking devices and starting the audio engine…".into();
            self.work(ui.ctx(), move |p| {
                Event::Prepared(p.prepare(&selection), selection)
            });
        }
    }

    fn microphone_status(&self) -> &'static str {
        if self.languages.native == self.languages.outgoing {
            "Microphone active · direct audio (languages match)."
        } else {
            "Microphone active · translating your voice."
        }
    }

    fn languages_ui(&mut self, ui: &mut egui::Ui) {
        let mut languages = self.languages.clone();
        ui.columns(2, |cols| {
            language_picker(&mut cols[0], "I speak", &mut languages.native);
            language_picker(
                &mut cols[1],
                "Translate my voice to",
                &mut languages.outgoing,
            );
        });
        self.update_languages(languages);
    }

    fn update_languages(&mut self, languages: Languages) {
        if languages != self.languages {
            if self.apply_languages(languages) {
                if self.zoom.session.is_some() {
                    self.zoom.update_active_status(&self.languages);
                } else if self.tab == Tab::Zoom {
                    self.zoom.status = "Languages updated.".into();
                } else {
                    self.status = if self.preview.is_some() {
                        self.microphone_status().into()
                    } else {
                        "Languages updated.".into()
                    };
                }
            } else if self.tab == Tab::Zoom {
                self.zoom.status.clone_from(&self.status);
            }
        }
    }

    fn apply_languages(&mut self, languages: Languages) -> bool {
        let Some(project) = &self.project else {
            return false;
        };
        match project.store_languages(&languages) {
            Ok(()) => {
                self.languages = languages;
                self.languages_saved = true;
                true
            }
            Err(error) => {
                self.status = error;
                false
            }
        }
    }

    fn key_ui(&mut self, ui: &mut egui::Ui) {
        let id = ui.make_persistent_id("private-key");
        if let Some(label) = &self.saved_key
            && !self.editing_key
        {
            let title = ui.label("Saved API key");
            let height = ui.spacing().interact_size.y;
            ui.allocate_ui_with_layout(
                egui::vec2(ui.available_width(), height),
                egui::Layout::left_to_right(egui::Align::Center),
                |ui| {
                    let width = ui.available_width() - ui.spacing().item_spacing.x - 120.;
                    let mut masked = label.as_str();
                    let field = egui::Frame::new()
                        .fill(ui.visuals().extreme_bg_color)
                        .corner_radius(ui.visuals().widgets.inactive.corner_radius)
                        .show(ui, |ui| {
                            ui.add_sized(
                                [width, height],
                                egui::TextEdit::singleline(&mut masked)
                                    .frame(false)
                                    .font(egui::TextStyle::Monospace)
                                    .vertical_align(egui::Align::Center)
                                    .desired_width(f32::INFINITY),
                            )
                        })
                        .inner;
                    field.labelled_by(title.id);
                    let edit = ui
                        .with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                            change_api_key_button(ui, !self.busy, "Change project API key")
                        })
                        .inner;
                    if edit.clicked() {
                        self.editing_key = true;
                        self.key_status.clear();
                        self.focus_key = true;
                    }
                },
            );
            return;
        }
        let label = ui.label(if self.saved_key.is_some() {
            "New API key"
        } else {
            "API key"
        });
        let field = ui.add(theme::text_field(
            ui,
            egui::TextEdit::singleline(&mut self.key)
                .id(id)
                .password(true)
                .hint_text("Paste API key")
                .desired_width(ui.available_width()),
        ));
        let field = field.labelled_by(label.id);
        if std::mem::take(&mut self.focus_key) {
            field.request_focus();
        }
        let enter = field.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter));
        let allowed = !self.busy && self.project.is_some() && !self.key.trim().is_empty();
        ui.horizontal(|ui| {
            if ui.add_enabled(allowed, egui::Link::new("Save")).clicked() || (allowed && enter) {
                let key = std::mem::take(&mut self.key);
                ui.ctx()
                    .data_mut(|d| d.remove::<egui::text_edit::TextEditState>(id));
                self.key_status = "Saving key…".into();
                self.work(ui.ctx(), move |p| Event::Key(p.store_key(key.trim())));
            }
            if self.editing_key
                && ui
                    .add_enabled(!self.busy, egui::Link::new("Cancel"))
                    .clicked()
            {
                self.key.clear();
                ui.ctx()
                    .data_mut(|d| d.remove::<egui::text_edit::TextEditState>(id));
                self.editing_key = false;
                self.key_status.clear();
            }
        });
    }
}

fn change_api_key_button(ui: &mut egui::Ui, enabled: bool, name: &str) -> egui::Response {
    let response = ui.add_enabled(enabled, egui::Button::new("Change API Key"));
    response.widget_info(|| egui::WidgetInfo::labeled(egui::WidgetType::Button, enabled, name));
    response
}

fn refresh_icon_button(ui: &mut egui::Ui, enabled: bool, label: &str) -> egui::Response {
    let image = icon(ui, egui::include_image!("../assets/lucide-refresh-ccw.svg"));
    let side = ui.spacing().interact_size.y;
    let response = ui
        .add_enabled_ui(enabled, |ui| {
            ui.spacing_mut().button_padding = egui::Vec2::ZERO;
            ui.add_sized([side, side], egui::Button::image(image))
        })
        .inner;
    response.widget_info(|| egui::WidgetInfo::labeled(egui::WidgetType::Button, enabled, label));
    if response.has_focus() {
        response.show_tooltip_text(label);
    }
    response.on_hover_text(label)
}

fn icon(ui: &egui::Ui, source: egui::ImageSource<'static>) -> egui::Image<'static> {
    egui::Image::new(source)
        .fit_to_exact_size(egui::vec2(15., 15.))
        .tint(ui.visuals().text_color())
}

fn device_picker(
    ui: &mut egui::Ui,
    label: egui::Id,
    width: f32,
    devices: &[Device],
    selection: &mut String,
) -> egui::Response {
    egui::ComboBox::from_id_salt(label)
        .width(width)
        .truncate()
        .selected_text(if selection.is_empty() {
            "Choose a device"
        } else {
            selection.as_str()
        })
        .show_ui(ui, |ui| {
            for device in devices {
                let name = &device.name;
                let display = match device.sample_rate {
                    Some(rate) => format!("{name} · {rate} Hz"),
                    None => name.to_owned(),
                };
                ui.selectable_value(selection, name.clone(), display);
            }
        })
        .response
        .labelled_by(label)
        .on_hover_text(selection.as_str())
}

fn language_picker(ui: &mut egui::Ui, label: &str, language: &mut String) {
    let title = ui.label(label);
    let selected = OPTIONS
        .iter()
        .find(|(code, _)| *code == language)
        .map(|(_, name)| *name)
        .unwrap_or(language.as_str());
    egui::ComboBox::from_id_salt(label)
        .width(ui.available_width())
        .selected_text(selected)
        .show_ui(ui, |ui| {
            for &(code, name) in OPTIONS {
                ui.selectable_value(language, code.to_owned(), name);
            }
        })
        .response
        .labelled_by(title.id);
}

fn is_billing_error(status: &str) -> bool {
    status.contains("Soniox payment required (402)")
        || status.contains("Soniox handshake returned HTTP 402")
}

impl App {
    fn render(&mut self, ctx: &egui::Context) {
        let chrome = egui::Frame::new()
            .fill(theme::SURFACE)
            .inner_margin(egui::Margin::symmetric(18, 9));
        egui::TopBottomPanel::top("navigation")
            .frame(chrome)
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    ui.add_enabled_ui(!self.my_voice.is_recording(), |ui| {
                        ui.selectable_value(&mut self.tab, Tab::Preview, "Preview");
                        ui.selectable_value(&mut self.tab, Tab::Zoom, "Zoom");
                        ui.selectable_value(&mut self.tab, Tab::Settings, "Settings");
                    });
                });
            });
        let id = match self.tab {
            Tab::Preview => "preview-audio-devices",
            Tab::Zoom => "zoom-audio-guide",
            Tab::Settings => "settings-voice-clone",
        };
        let width = ctx.available_rect().width() * 0.36;
        egui::SidePanel::right(id)
            .resizable(false)
            .exact_width(width)
            .show_separator_line(true)
            .frame(
                egui::Frame::new()
                    .fill(theme::SURFACE)
                    .inner_margin(egui::Margin::symmetric(18, 22)),
            )
            .show(ctx, |ui| match self.tab {
                Tab::Preview => self.preview_devices_ui(ui),
                Tab::Zoom => self.zoom_guide_ui(ui),
                Tab::Settings => self.clone_voice_panel(ui),
            });
        self.status_ui(ctx, chrome);
        egui::CentralPanel::default()
            .frame(
                egui::Frame::central_panel(&ctx.style())
                    .inner_margin(egui::Margin::symmetric(22, 22)),
            )
            .show(ctx, |ui| match self.tab {
                Tab::Preview => self.preview_ui(ui),
                Tab::Zoom => self.zoom_ui(ui),
                Tab::Settings => {
                    ui.add_enabled_ui(!self.my_voice.is_recording(), |ui| {
                        self.key_ui(ui);
                        if self.saved_key.is_some() {
                            theme::divider(ui);
                            self.balance_ui(ui);
                        }
                        theme::divider(ui);
                        self.outgoing_voice_ui(ui);
                    })
                    .inner
                }
            });
    }

    fn status_ui(&self, ctx: &egui::Context, frame: egui::Frame) {
        let (message, live) = match self.tab {
            Tab::Preview => (self.status.as_str(), self.preview.is_some()),
            Tab::Zoom => (self.zoom.status.as_str(), self.zoom.session.is_some()),
            Tab::Settings => (self.key_status.as_str(), false),
        };
        let audio = matches!(self.tab, Tab::Preview | Tab::Zoom);
        let message = if audio && message.is_empty() {
            "Audio stopped"
        } else {
            message
        };
        let billing = audio && is_billing_error(message);
        let color = match (live, billing) {
            (true, _) => theme::SUCCESS,
            (false, true) => ctx.style().visuals.warn_fg_color,
            _ => theme::MUTED,
        };
        let action = billing.then_some((
            "Open Soniox Billing",
            "https://console.soniox.com/org/billing/overview/",
        ));
        let frame = if audio {
            frame.fill(ctx.style().visuals.panel_fill)
        } else {
            frame
        };
        theme::status_bar(ctx, frame, message, color, action, audio);
    }
}

impl eframe::App for App {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        self.receive();
        if self.audio_in_use() {
            ctx.request_repaint_after(Duration::from_millis(500));
        }
        self.render(ctx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> App {
        let (tx, rx) = mpsc::channel();
        App {
            project: None,
            tab: Tab::Preview,
            devices: Devices::default(),
            selection: Selection::default(),
            key: String::new(),
            saved_key: Some("snx_proj_example••••".into()),
            editing_key: false,
            focus_key: false,
            key_status: String::new(),
            languages: Languages::default(),
            languages_saved: false,
            my_voice: Default::default(),
            billing: Default::default(),
            preview: None,
            zoom: Default::default(),
            busy: false,
            status: String::new(),
            tx,
            rx,
        }
    }

    fn render_fixture(
        app: &mut App,
        ctx: &egui::Context,
        events: Vec<egui::Event>,
    ) -> egui::accesskit::TreeUpdate {
        let screen_rect = egui::Rect::from_min_size(egui::Pos2::ZERO, theme::WINDOW_SIZE.into());
        let input = egui::RawInput {
            screen_rect: Some(screen_rect),
            events,
            ..Default::default()
        };
        ctx.run(input, |ctx| app.render(ctx))
            .platform_output
            .accesskit_update
            .unwrap()
    }

    fn widget<'a>(tree: &'a egui::accesskit::TreeUpdate, name: &str) -> &'a egui::accesskit::Node {
        tree.nodes
            .iter()
            .map(|(_, node)| node)
            .find(|node| node.label() == Some(name) || node.value() == Some(name))
            .unwrap_or_else(|| panic!("Missing visible widget {name:?}"))
    }

    fn click_fixture(
        app: &mut App,
        ctx: &egui::Context,
        node: &egui::accesskit::Node,
    ) -> egui::accesskit::TreeUpdate {
        let bounds = node.bounds().unwrap();
        let point = egui::pos2(
            ((bounds.x0 + bounds.x1) / 2.) as f32,
            ((bounds.y0 + bounds.y1) / 2.) as f32,
        );
        let event = |pressed| egui::Event::PointerButton {
            pos: point,
            button: egui::PointerButton::Primary,
            pressed,
            modifiers: egui::Modifiers::NONE,
        };
        render_fixture(
            app,
            ctx,
            vec![egui::Event::PointerMoved(point), event(true)],
        );
        render_fixture(app, ctx, vec![event(false)])
    }

    #[test]
    fn preview_groups_languages_and_devices_and_keeps_status_at_the_bottom() {
        let ctx = egui::Context::default();
        theme::apply(&ctx);
        ctx.enable_accesskit();
        let mut app = fixture();
        let preview = render_fixture(&mut app, &ctx, vec![]);
        let title = widget(&preview, "Voice preview").bounds().unwrap();
        let start = widget(&preview, "Start preview").bounds().unwrap();
        let native = widget(&preview, "I speak").bounds().unwrap();
        let outgoing = widget(&preview, "Translate my voice to").bounds().unwrap();
        let status = widget(&preview, "Audio stopped").bounds().unwrap();
        let refresh = widget(&preview, "Refresh devices").bounds().unwrap();
        let devices = widget(&preview, "Audio devices").bounds().unwrap();
        let mic = widget(&preview, "Microphone").bounds().unwrap();
        let headphones = widget(&preview, "Headphones").bounds().unwrap();
        assert!((start.x0 - title.x0).abs() <= 1.);
        assert!(native.x1 < outgoing.x0 && outgoing.x1 < devices.x0);
        assert!(outgoing.y1 < start.y0 && start.y1 < status.y0);
        assert!(status.y0 > f64::from(theme::WINDOW_SIZE[1]) - 40.);
        assert!(devices.y1 < mic.y0 && mic.y1 < headphones.y0);
        assert!(devices.x1 < refresh.x0);
        assert_eq!(refresh.width(), refresh.height());
        assert!(
            !preview
                .nodes
                .iter()
                .any(|(_, node)| node.value() == Some("Hear others in"))
        );
    }

    #[test]
    fn fixed_window_fits_zoom_actions_and_a_wrapping_error() {
        let ctx = egui::Context::default();
        theme::apply(&ctx);
        ctx.enable_accesskit();
        let mut app = fixture();
        app.tab = Tab::Zoom;
        app.zoom.status = "Zoom audio stopped. Soniox payment required (402). Add funds to the organization in Soniox Billing, or check the monthly limit shown in your Soniox account before trying again.".into();
        let zoom = render_fixture(&mut app, &ctx, vec![]);
        let incoming = widget(&zoom, "Hear others in").bounds().unwrap();
        let outgoing = widget(&zoom, "Send my voice via").bounds().unwrap();
        let guide = widget(&zoom, "Select in Zoom").bounds().unwrap();
        let title = widget(&zoom, "Zoom audio").bounds().unwrap();
        let start = widget(&zoom, "Start Zoom").bounds().unwrap();
        assert!((start.x0 - title.x0).abs() <= 1.);
        assert!(incoming.y1 < outgoing.y0 && outgoing.y1 < start.y0);
        assert!(outgoing.x1 < guide.x0);
        let error = widget(&zoom, &app.zoom.status).bounds().unwrap();
        let billing = widget(&zoom, "Open Soniox Billing").bounds().unwrap();
        assert!(start.y1 < error.y0, "Start {start:?}, status {error:?}");
        assert!(billing.y1 <= theme::WINDOW_SIZE[1].into());
    }

    #[test]
    fn zoom_outgoing_selectors_share_a_row_and_equal_widths() {
        let ctx = egui::Context::default();
        theme::apply(&ctx);
        ctx.enable_accesskit();
        let mut app = fixture();
        app.tab = Tab::Zoom;
        let zoom = render_fixture(&mut app, &ctx, vec![]);
        widget(&zoom, "Set up voice and meeting audio.");
        let labels = ["I speak", "Translate my voice to", "Send my voice via"]
            .map(|name| widget(&zoom, name).bounds().unwrap());
        for label in labels {
            assert!((label.y0 - labels[0].y0).abs() <= 0.5, "{labels:?}");
            assert!((label.y1 - labels[0].y1).abs() <= 0.5, "{labels:?}");
        }
        let start = widget(&zoom, "Start Zoom").bounds().unwrap();
        let mut selectors: Vec<_> = zoom
            .nodes
            .iter()
            .map(|(_, node)| node)
            .filter(|n| n.role() == egui::accesskit::Role::ComboBox)
            .filter_map(egui::accesskit::Node::bounds)
            .filter(|rect| rect.y0 >= labels[0].y1 && rect.y1 < start.y0)
            .collect();
        selectors.sort_by(|a, b| a.x0.total_cmp(&b.x0));
        assert_eq!(selectors.len(), 3);
        for selector in &selectors {
            assert!(
                (selector.width() - selectors[0].width()).abs() <= 1.,
                "{selectors:?}"
            );
            assert!(
                (selector.y0 - selectors[0].y0).abs() <= 0.5,
                "{selectors:?}"
            );
            assert!(
                (selector.y1 - selectors[0].y1).abs() <= 0.5,
                "{selectors:?}"
            );
        }
        let first_gap = selectors[1].x0 - selectors[0].x1;
        let second_gap = selectors[2].x0 - selectors[1].x1;
        assert!(first_gap > 0. && (first_gap - second_gap).abs() <= 1.);
        let refresh = widget(&zoom, "Refresh devices").bounds().unwrap();
        assert_eq!(refresh.width(), refresh.height());
    }

    #[test]
    fn zoom_guide_shows_the_full_image_without_extra_device_rows() {
        let ctx = egui::Context::default();
        theme::apply(&ctx);
        ctx.enable_accesskit();
        egui_extras::install_image_loaders(&ctx);
        let mut app = fixture();
        app.tab = Tab::Zoom;
        let tree = render_fixture(&mut app, &ctx, vec![]);
        let image = widget(
            &tree,
            "Example of the Zoom Audio menu with microphone and speaker options.",
        )
        .bounds()
        .unwrap();
        let instructions = widget(&tree, "Open the menu next to Audio.")
            .bounds()
            .unwrap();
        assert!(image.y0 > instructions.y1 && image.y0 - instructions.y1 < 24.);
        assert!(image.width() > 230.);
        assert!((image.height() - image.width() * 224. / 345.).abs() <= 1.);
        assert!(!tree.nodes.iter().any(|(_, node)| {
            node.label() == Some("Enlarge example")
                || matches!(
                    node.value(),
                    Some("Select a microphone" | "Select a speaker")
                )
        }));
    }

    #[test]
    fn voice_catalog_result_does_not_unlock_another_operation() {
        let mut app = fixture();
        let generation = app.my_voice.begin_catalog_request();
        assert!(!app.busy);
        app.busy = true;
        app.tx
            .send(Event::Voices(generation, Ok(Vec::new())))
            .unwrap();
        app.receive();
        assert!(app.busy);
    }

    #[test]
    fn settings_can_show_both_key_editors_without_hiding_actions() {
        let ctx = egui::Context::default();
        theme::apply(&ctx);
        ctx.enable_accesskit();
        let mut app = fixture();
        app.tab = Tab::Settings;
        app.editing_key = true;
        let tree = render_fixture(&mut app, &ctx, vec![]);
        let tree = click_fixture(&mut app, &ctx, widget(&tree, "Connect balance"));
        widget(&tree, "New API key");
        widget(&tree, "Organization API key with Balance permission");
        let credit = widget(&tree, "Organization credit").bounds().unwrap();
        let voice = widget(&tree, "Outgoing voice").bounds().unwrap();
        let refresh = widget(&tree, "Refresh voices").bounds().unwrap();
        let name = widget(&tree, "New voice name").bounds().unwrap();
        assert!(credit.y1 < voice.y0 && voice.y1 < theme::WINDOW_SIZE[1].into());
        assert!(voice.x0 < refresh.x0 && refresh.x1 < name.x0);
        assert_eq!(refresh.width(), refresh.height());
        assert!(
            !tree
                .nodes
                .iter()
                .any(|(_, node)| node.label() == Some("My voice"))
        );
        for control in ["Record sample", "Choose audio…", "Clone voice"] {
            let action = tree
                .nodes
                .iter()
                .map(|(_, node)| node)
                .find(|node| node.label() == Some(control))
                .expect("clone action is available in Settings");
            let bounds = action.bounds().unwrap();
            assert!(bounds.x0 >= name.x0 && bounds.x1 <= theme::WINDOW_SIZE[0].into());
            assert!(bounds.y0 > name.y1 && bounds.y1 < theme::WINDOW_SIZE[1].into());
            assert!(action.is_disabled());
        }
        let cancel: Vec<_> = tree
            .nodes
            .iter()
            .map(|(_, node)| node)
            .filter(|node| node.label() == Some("Cancel"))
            .collect();
        assert_eq!(cancel.len(), 2);
        assert!(
            cancel
                .iter()
                .all(|node| node.bounds().unwrap().y1 < theme::WINDOW_SIZE[1].into())
        );
    }

    #[test]
    fn billing_action_only_for_provider_payment_errors() {
        assert!(is_billing_error(
            "Preview stopped. Soniox payment required (402). Add funds."
        ));
        assert!(is_billing_error(
            "Preview stopped. Soniox handshake returned HTTP 402"
        ));
        assert!(!is_billing_error(
            "Preview stopped. Soniox handshake returned HTTP 401"
        ));
        assert!(!is_billing_error("Connect the microphone."));
    }
}
