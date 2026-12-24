//! The settings of the terminal app (`screens/settings.ts`).

use crate::app::App;
use crate::protocol::{Command, SettingsView};
use gpui_kit::component::{
    ActiveTheme, Disableable, Sizable, h_flex, input::Input, input::InputState, switch::Switch, v_flex,
};
use gpui_kit::{
    AnyElement, AppContext, Context, Entity, Focusable, InteractiveElement, IntoElement,
    ParentElement, StatefulInteractiveElement, Styled, Window, div, px,
};

/// Engine key, label, and what the number means.
const NUMBERS: [(&str, &str, &str); 3] = [
    ("cacheSizeMb", "Audio cache cap", "MB, 0 = unlimited"),
    (
        "cacheAgeDays",
        "Cache age limit",
        "days, 0 = off, applied at startup",
    ),
    ("streamTtlHours", "Stream URL TTL", "hours"),
];

fn numbers(s: &SettingsView) -> [f64; 3] {
    [s.cache_size_mb, s.cache_age_days, s.stream_ttl_hours]
}

impl App {
    /// The number fields, which save on Enter or when left.
    pub fn setting_fields(window: &mut Window, cx: &mut Context<Self>) -> [Entity<InputState>; 3] {
        std::array::from_fn(|index| {
            let field = cx.new(|cx| InputState::new(window, cx));
            cx.subscribe_in(&field, window, move |app, _, e, window, cx| {
                use gpui_kit::component::input::InputEvent;
                if matches!(e, InputEvent::PressEnter { .. } | InputEvent::Blur) {
                    app.save_number(index, window, cx);
                }
            })
            .detach();
            field
        })
    }

    pub fn toggle_settings(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.model.settings_open {
            return self.go_back(window, cx);
        }
        self.model.close_search();
        self.model.settings_open = true;
        self.send(Command::Settings, cx);
        self.focus.focus(window, cx);
    }

    /// Puts the saved values in the fields, except the one being typed in.
    pub fn fill_settings(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(settings) = &self.model.settings else {
            return;
        };
        for (field, value) in self.setting_inputs.clone().iter().zip(numbers(settings)) {
            if !field.read(cx).focus_handle(cx).is_focused(window) {
                field.update(cx, |s, cx| s.set_value(value.to_string(), window, cx));
            }
        }
    }

    /// Anything but a whole number puts the saved value back.
    fn save_number(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(settings) = &self.model.settings else {
            return;
        };
        let saved = numbers(settings)[index];
        let field = self.setting_inputs[index].clone();
        match field.read(cx).value().trim().parse::<u32>() {
            Ok(n) if f64::from(n) != saved => {
                let key = NUMBERS[index].0;
                self.send(
                    Command::SettingsSet {
                        key,
                        value: n.into(),
                    },
                    cx,
                );
            }
            Ok(_) => {}
            Err(_) => field.update(cx, |s, cx| s.set_value(saved.to_string(), window, cx)),
        }
    }

    pub fn settings_view(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let muted = cx.theme().muted_foreground;
        let closed = self.model.closed;
        let row = |label: &'static str, hint: &'static str, control: AnyElement| {
            h_flex()
                .flex_shrink_0()
                .gap_3()
                .child(
                    v_flex()
                        .flex_1()
                        .min_w_0()
                        .child(label)
                        .child(div().text_sm().text_color(muted).child(hint)),
                )
                .child(control)
        };
        let toggle = |key: &'static str, label: &'static str, on: bool, cx: &mut Context<Self>| {
            Switch::new(key)
                .checked(on)
                .accessibility_label(label)
                .disabled(closed)
                .on_click(cx.listener(move |app, on: &bool, _, cx| {
                    let value = (*on).into();
                    app.send(Command::SettingsSet { key, value }, cx);
                }))
                .into_any_element()
        };

        let body = v_flex()
            .id("settings")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .px_6()
            .py_2()
            .gap_4();
        let body = match &self.model.settings {
            None => body.child(div().text_color(muted).child("Loading…")),
            Some(settings) => body
                .children(NUMBERS.iter().zip(&self.setting_inputs).map(
                    |(&(_, label, hint), field)| {
                        let input = div()
                            .w(px(96.))
                            .flex_shrink_0()
                            .child(Input::new(field).small().disabled(closed));
                        row(label, hint, input.into_any_element())
                    },
                ))
                .child(row(
                    "Progressive playback",
                    "Experimental: play while downloading",
                    toggle(
                        "progressive",
                        "Progressive playback",
                        settings.progressive,
                        cx,
                    ),
                ))
                .child(row(
                    "Radio when queue ends",
                    "Continue with related songs",
                    toggle("radio", "Radio when queue ends", settings.radio, cx),
                )),
        };

        v_flex()
            .flex_1()
            .min_h_0()
            .child(self.back_bar("Settings".to_string(), false, cx))
            .child(body)
    }
}
