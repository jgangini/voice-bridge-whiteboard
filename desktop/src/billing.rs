use crate::voices::Balance;
use crate::{App, Event, billing_key, change_api_key_button, theme, voices};
use eframe::egui;

const BILLING_URL: &str = "https://console.soniox.com/org/billing/overview/";

#[derive(Default)]
pub(super) struct Billing {
    pub(super) has_key: bool,
    pub(super) loading: bool,
    status: String,
    key_input: String,
    editing: bool,
    balance: Option<Balance>,
}

impl Billing {
    pub(super) fn new() -> Self {
        Self {
            has_key: billing_key::present(),
            ..Self::default()
        }
    }

    pub(super) fn receive(&mut self, result: Result<Balance, String>, saved: bool) {
        self.loading = false;
        match result {
            Ok(balance) => {
                self.balance = Some(balance);
                self.status.clear();
                if saved {
                    self.has_key = true;
                    self.editing = false;
                }
            }
            Err(error) => {
                if !saved {
                    self.balance = None;
                }
                self.status = error;
            }
        }
    }
}

impl App {
    pub(super) fn refresh_balance(&mut self, ctx: &egui::Context) {
        self.billing.loading = true;
        self.billing.status.clear();
        self.dispatch(ctx, || {
            Event::Balance(
                billing_key::read().and_then(|key| voices::balance(&key)),
                false,
            )
        });
    }

    pub(super) fn balance_ui(&mut self, ui: &mut egui::Ui) {
        theme::section(ui, "Organization credit");
        ui.horizontal_wrapped(|ui| {
            self.balance_value(ui);
            self.balance_actions(ui);
        });
        if let Some(balance) = &self.billing.balance
            && !balance.invoiced
        {
            let total = balance.available + balance.used;
            let fraction = if total > 0. {
                (balance.available / total) as f32
            } else {
                0.
            };
            ui.add(
                egui::ProgressBar::new(fraction)
                    .desired_height(4.)
                    .fill(theme::SUCCESS),
            );
        }
        if self.billing.editing {
            self.billing_key_ui(ui);
        }
        if !self.billing.status.is_empty() && !self.billing.loading {
            ui.colored_label(ui.visuals().error_fg_color, &self.billing.status);
        }
    }

    fn balance_value(&self, ui: &mut egui::Ui) {
        if self.billing.loading {
            ui.label("Checking…");
            return;
        }
        match &self.billing.balance {
            Some(balance) if balance.invoiced => {
                ui.label("Billed by invoice");
            }
            Some(balance) => {
                ui.label(
                    egui::RichText::new(format!("USD ${:.2} available", balance.available))
                        .color(theme::SUCCESS),
                );
            }
            None if self.billing.has_key => {
                ui.label("Unavailable");
            }
            None => {
                ui.label("Balance key required");
            }
        }
    }

    fn balance_actions(&mut self, ui: &mut egui::Ui) {
        if self.billing.loading || self.billing.editing {
            return;
        }
        if self.billing.has_key && ui.button("Refresh").clicked() {
            self.refresh_balance(ui.ctx());
        }
        if self
            .billing
            .balance
            .as_ref()
            .is_some_and(|balance| balance.exhausted)
        {
            ui.hyperlink_to("Add funds", BILLING_URL);
        }
        let edit = if self.billing.has_key {
            change_api_key_button(ui, true, "Change organization API key")
        } else {
            ui.button("Connect balance")
        };
        if edit.clicked() {
            self.billing.editing = true;
            self.billing.status.clear();
        }
    }

    fn billing_key_ui(&mut self, ui: &mut egui::Ui) {
        let label = ui
            .horizontal_wrapped(|ui| {
                let label = ui.label("Organization API key with Balance permission");
                ui.hyperlink_to(
                    "How to get this key",
                    "https://docs.soniox.com/console/organization-api#creating-and-editing-a-key",
                );
                label
            })
            .inner;
        let key_id = ui.make_persistent_id("billing-key");
        ui.add_enabled(
            !self.billing.loading,
            theme::text_field(
                ui,
                egui::TextEdit::singleline(&mut self.billing.key_input)
                    .id(key_id)
                    .password(true)
                    .hint_text("Paste organization API key")
                    .desired_width(f32::INFINITY),
            ),
        )
        .labelled_by(label.id);
        ui.horizontal(|ui| {
            let can_save = !self.billing.loading
                && self.project.is_some()
                && !self.billing.key_input.trim().is_empty();
            if ui.add_enabled(can_save, egui::Link::new("Save")).clicked()
                && let Some(project) = self.project.clone()
            {
                let key = std::mem::take(&mut self.billing.key_input);
                ui.ctx()
                    .data_mut(|data| data.remove::<egui::text_edit::TextEditState>(key_id));
                self.billing.loading = true;
                self.billing.status = "Checking the key with Soniox…".into();
                self.dispatch(ui.ctx(), move || {
                    Event::Balance(
                        voices::balance(key.trim()).and_then(|balance| {
                            project.store_billing_key(key.trim())?;
                            Ok(balance)
                        }),
                        true,
                    )
                });
            }
            if ui
                .add_enabled(!self.billing.loading, egui::Link::new("Cancel"))
                .clicked()
            {
                self.billing.editing = false;
                self.billing.key_input.clear();
                ui.ctx()
                    .data_mut(|data| data.remove::<egui::text_edit::TextEditState>(key_id));
                self.billing.status.clear();
            }
        });
    }
}
