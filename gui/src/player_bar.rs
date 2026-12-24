//! The bottom bar: transport, seek and volume.

use crate::app::App;
use crate::model::format_time;
use crate::protocol::{Command, Playback, Repeat};
use gpui_kit::component::{
    ActiveTheme, Disableable, Icon, Selectable,
    button::{Button, ButtonVariants},
    h_flex,
    slider::Slider,
};
use gpui_kit::{Context, IntoElement, ParentElement, Styled, assets::IconName, div};

impl App {
    pub fn player_bar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let muted = cx.theme().muted_foreground;
        let border = cx.theme().border;
        let panel = cx.theme().status_bar;
        let loading = self.model.loading();
        let closed = self.model.closed;
        let state = self.model.state.as_ref();
        let duration = state.and_then(|s| s.duration);
        let has_next = state.is_some_and(|s| s.can_next);
        let shuffle = state.is_some_and(|s| s.shuffle);
        let repeat = state.map_or(Repeat::Off, |s| s.repeat);
        let shuffle_tip = if shuffle { "Shuffle: on" } else { "Shuffle: off" };
        let (repeat_icon, repeat_tip) = match repeat {
            Repeat::Off => (IconName::Repeat, "Repeat: off"),
            Repeat::All => (IconName::Repeat, "Repeat: all"),
            Repeat::One => (IconName::Repeat1, "Repeat: one"),
        };
        let position = if self.seeking {
            self.seek.read(cx).value().end() as f64
        } else {
            state.map_or(0., |s| s.position)
        };

        let playing = self.playback() == Playback::Playing;
        let toggle_label = if playing { "Pause" } else { "Play" };
        let toggle_tip = format!("{toggle_label} (Space)");

        h_flex()
            .flex_shrink_0()
            .px_4()
            .py_3()
            .gap_3()
            .border_t_1()
            .border_color(border)
            .bg(panel)
            .text_sm()
            .text_color(muted)
            .child(
                Button::new("shuffle")
                    .ghost()
                    .icon(Icon::new(IconName::Shuffle))
                    .selected(shuffle)
                    .tooltip(shuffle_tip)
                    .accessibility_label(shuffle_tip)
                    .disabled(closed)
                    .on_click(cx.listener(|app, _, _, cx| app.send(Command::Shuffle, cx))),
            )
            .child(
                Button::new("toggle")
                    .primary()
                    .size_10()
                    .rounded_full()
                    .icon(Icon::new(if playing {
                        IconName::Pause
                    } else {
                        IconName::Play
                    }))
                    .tooltip(toggle_tip)
                    .accessibility_label(toggle_label)
                    .loading(loading)
                    .disabled(!self.model.can_toggle())
                    .on_click(cx.listener(|app, _, _, cx| app.send(Command::Toggle, cx))),
            )
            .child(
                Button::new("next")
                    .ghost()
                    .icon(Icon::new(IconName::SkipForward))
                    .tooltip("Next song")
                    .accessibility_label("Next song")
                    .disabled(closed || !has_next)
                    .on_click(cx.listener(|app, _, _, cx| app.send(Command::Next, cx))),
            )
            .child(
                Button::new("repeat")
                    .ghost()
                    .icon(Icon::new(repeat_icon))
                    .selected(repeat != Repeat::Off)
                    .tooltip(repeat_tip)
                    .accessibility_label(repeat_tip)
                    .disabled(closed)
                    .on_click(cx.listener(|app, _, _, cx| app.send(Command::Repeat, cx))),
            )
            .child(h_flex().w_11().justify_end().child(format_time(position)))
            .child(
                div().flex_1().child(
                    Slider::new(&self.seek)
                        .accessibility_label("Position in song")
                        .disabled(closed || duration.is_none()),
                ),
            )
            .child(
                div()
                    .w_11()
                    .child(duration.map_or("--:--".to_string(), format_time)),
            )
            .child(
                Button::new("lyrics")
                    .ghost()
                    .label("Lyrics")
                    .selected(self.model.lyrics_shown())
                    .disabled(closed)
                    .on_click(cx.listener(|app, _, window, cx| app.toggle_lyrics(window, cx))),
            )
            .child(Icon::new(IconName::Volume2))
            .child(
                div().w_24().child(
                    Slider::new(&self.volume)
                        .accessibility_label("Volume")
                        .disabled(closed),
                ),
            )
    }
}
