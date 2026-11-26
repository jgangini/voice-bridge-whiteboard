use eframe::egui::{self, Color32, FontId, RichText, Stroke, TextStyle};

pub(crate) const WINDOW_SIZE: [f32; 2] = [760., 536.];
pub(crate) const SESSION_BUTTON_SIZE: [f32; 2] = [80., 32.];
pub(crate) const SURFACE: Color32 = Color32::from_rgb(32, 36, 43);
pub(crate) const BORDER: Color32 = Color32::from_rgb(56, 63, 74);
pub(crate) const MUTED: Color32 = Color32::from_rgb(168, 179, 194);
pub(crate) const SUCCESS: Color32 = Color32::from_rgb(133, 220, 179);
const CANVAS: Color32 = Color32::from_rgb(27, 29, 34);
const INPUT: Color32 = Color32::from_rgb(25, 27, 32);
const TEXT: Color32 = Color32::from_rgb(237, 241, 247);
const ACCENT: Color32 = Color32::from_rgb(24, 94, 175);
const ACCENT_HOVER: Color32 = Color32::from_rgb(35, 108, 196);
const FOCUS: Color32 = Color32::from_rgb(119, 183, 255);
const LINK: Color32 = Color32::from_rgb(157, 202, 255);
const SELECTED: Color32 = Color32::from_rgb(38, 62, 92);
const CONTROL_BORDER: Color32 = Color32::from_rgb(104, 119, 139);

pub(crate) fn apply(ctx: &egui::Context) {
    ctx.set_theme(egui::Theme::Dark);
    ctx.set_visuals(egui::Visuals::dark());
    ctx.style_mut(|style| {
        style.spacing.item_spacing = egui::vec2(10., 6.);
        style.spacing.interact_size.y = 28.;
        style.spacing.button_padding = egui::vec2(9., 4.);
        style
            .text_styles
            .insert(TextStyle::Body, FontId::proportional(14.));
        style
            .text_styles
            .insert(TextStyle::Button, FontId::proportional(14.));
        style
            .text_styles
            .insert(TextStyle::Heading, FontId::proportional(23.));
        style
            .text_styles
            .insert(TextStyle::Small, FontId::proportional(12.));
        let v = &mut style.visuals;
        v.panel_fill = CANVAS;
        v.window_fill = SURFACE;
        v.window_stroke = Stroke::new(1., BORDER);
        v.extreme_bg_color = INPUT;
        v.faint_bg_color = SURFACE;
        v.hyperlink_color = LINK;
        v.warn_fg_color = Color32::from_rgb(242, 189, 115);
        v.error_fg_color = Color32::from_rgb(255, 154, 147);
        v.selection.bg_fill = SELECTED;
        v.selection.stroke = Stroke::new(1., FOCUS);

        v.widgets.noninteractive.bg_stroke = Stroke::new(1., BORDER);
        v.widgets.noninteractive.fg_stroke.color = TEXT;
        for (widget, fill, border, width) in [
            (&mut v.widgets.inactive, SURFACE, CONTROL_BORDER, 1.),
            (
                &mut v.widgets.hovered,
                Color32::from_rgb(43, 50, 61),
                LINK,
                1.,
            ),
            (&mut v.widgets.active, SELECTED, FOCUS, 2.),
            (&mut v.widgets.open, SELECTED, FOCUS, 1.),
        ] {
            widget.bg_fill = fill;
            widget.weak_bg_fill = fill;
            widget.bg_stroke = Stroke::new(width, border);
            widget.fg_stroke.color = TEXT;
            widget.corner_radius = egui::CornerRadius::same(5);
            widget.expansion = 0.;
        }
    });
}

pub(crate) fn primary(ui: &mut egui::Ui, enabled: bool, label: &str) -> egui::Response {
    ui.scope(|ui| {
        let widgets = &mut ui.visuals_mut().widgets;
        for (style, fill) in [
            (&mut widgets.inactive, ACCENT),
            (&mut widgets.hovered, ACCENT_HOVER),
            (&mut widgets.active, ACCENT),
        ] {
            style.bg_fill = fill;
            style.weak_bg_fill = fill;
            style.fg_stroke.color = Color32::WHITE;
        }
        ui.add_enabled(
            enabled,
            egui::Button::new(RichText::new(label).strong()).min_size(SESSION_BUTTON_SIZE.into()),
        )
    })
    .inner
}

pub(crate) fn section(ui: &mut egui::Ui, label: &str) {
    ui.label(RichText::new(label).size(15.).strong());
}

pub(crate) fn text_field<'a>(ui: &egui::Ui, field: egui::TextEdit<'a>) -> egui::TextEdit<'a> {
    field
        .min_size(egui::vec2(0., ui.spacing().interact_size.y))
        .margin(egui::Margin::symmetric(9, 4))
        .vertical_align(egui::Align::Center)
}

pub(crate) fn divider(ui: &mut egui::Ui) {
    ui.add_space(4.);
    ui.separator();
    ui.add_space(4.);
}

pub(crate) fn hint(ui: &mut egui::Ui, text: &str) {
    ui.label(RichText::new(text).color(MUTED));
}

pub(crate) fn status_bar(
    ctx: &egui::Context,
    frame: egui::Frame,
    message: &str,
    color: Color32,
    action: Option<(&str, &str)>,
    show_indicator: bool,
) {
    if message.is_empty() {
        return;
    }
    let style = ctx.style();
    let margin = frame.inner_margin.sum();
    let indicator_size = 7.;
    let indicator_width = if show_indicator {
        indicator_size + style.spacing.item_spacing.x
    } else {
        0.
    };
    let width = ctx.available_rect().width() - margin.x - indicator_width;
    let font = TextStyle::Body.resolve(&style);
    let height = ctx.fonts(|fonts| {
        let message = fonts.layout(message.to_owned(), font.clone(), color, width);
        let link = action.map_or(0., |_| {
            fonts.row_height(&font) + style.spacing.item_spacing.y
        });
        (message.size().y + link + margin.y).ceil() + 2.
    });
    egui::TopBottomPanel::bottom("session-status")
        .frame(frame)
        .exact_height(height)
        .show(ctx, |ui| {
            if show_indicator {
                ui.allocate_ui_with_layout(
                    egui::vec2(ui.available_width(), 0.),
                    egui::Layout::left_to_right(egui::Align::Center),
                    |ui| {
                        let (dot, _) = ui.allocate_exact_size(
                            egui::Vec2::splat(indicator_size),
                            egui::Sense::hover(),
                        );
                        ui.painter()
                            .circle_filled(dot.center(), indicator_size * 0.5, color);
                        ui.add(egui::Label::new(RichText::new(message).color(color)).wrap());
                    },
                );
            } else {
                ui.label(RichText::new(message).color(color));
            }
            if let Some((label, url)) = action {
                ui.hyperlink_to(label, url);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_line_editor_matches_a_combo_box() {
        let ctx = egui::Context::default();
        apply(&ctx);
        let mut combo_height = 0.;
        let output = ctx.run(egui::RawInput::default(), |ctx| {
            egui::CentralPanel::default().show(ctx, |ui| {
                let combo = egui::ComboBox::from_id_salt("outgoing")
                    .selected_text("Engine default")
                    .show_ui(ui, |_| {})
                    .response;
                combo_height = combo.rect.height();
                let mut name = String::new();
                ui.add(text_field(ui, egui::TextEdit::singleline(&mut name)));
            });
        });
        let input_frame = output
            .shapes
            .iter()
            .find_map(|shape| match &shape.shape {
                egui::Shape::Rect(rect) if rect.fill == INPUT => Some(rect.rect),
                _ => None,
            })
            .expect("text field frame was painted");
        assert_eq!(combo_height, input_frame.height());
    }
}
