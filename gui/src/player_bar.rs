//! The bottom bar: transport, seek and volume.

use crate::app::App;
use crate::model::format_time;
use crate::protocol::{Command, Playback};
use gpui_kit::component::{
    ActiveTheme, Disableable, Icon, Selectable, Sizable,
    button::{Button, ButtonVariants},
    h_flex,
    slider::Slider,
};
use gpui_kit::{Context, IntoElement, ParentElement, Styled, assets::IconName, div, px};

impl App {
    pub fn player_bar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let muted = cx.theme().muted_foreground;
        let border = cx.theme().border;
        let panel = cx.theme().secondary.opacity(0.4);
        let loading = self.model.loading();
        let closed = self.model.closed;
        let state = self.model.state.as_ref();
        let duration = state.and_then(|s| s.duration);
        let has_next = state.is_some_and(|s| !s.upcoming.is_empty());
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
                Button::new("toggle")
                    .primary()
                    .large()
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
                    .large()
                    .icon(Icon::new(IconName::SkipForward))
                    .tooltip("Next song")
                    .accessibility_label("Next song")
                    .disabled(closed || !has_next)
                    .on_click(cx.listener(|app, _, _, cx| app.send(Command::Next, cx))),
            )
            .child(
                h_flex()
                    .w(px(44.))
                    .justify_end()
                    .child(format_time(position)),
            )
            .child(
                div().flex_1().child(
                    Slider::new(&self.seek)
                        .accessibility_label("Position in song")
                        .disabled(closed || duration.is_none()),
                ),
            )
            .child(
                div()
                    .w(px(44.))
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
                div().w(px(110.)).child(
                    Slider::new(&self.volume)
                        .accessibility_label("Volume")
                        .disabled(closed),
                ),
            )
    }
}
