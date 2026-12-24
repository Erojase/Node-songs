//! The bottom bar: current song, transport, seek and volume.

use crate::app::App;
use crate::model::format_time;
use crate::protocol::{Command, ItemState, Playback};
use gpui_kit::component::{
    ActiveTheme, Disableable, Icon, Sizable,
    button::{Button, ButtonVariants},
    h_flex,
    slider::Slider,
    v_flex,
};
use gpui_kit::{
    Context, FontWeight, IntoElement, ParentElement, Styled, assets::IconName, div, px,
};

impl App {
    pub fn player_bar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let muted = cx.theme().muted_foreground;
        let border = cx.theme().border;
        let closed = self.model.closed;
        let state = self.model.state.as_ref();
        let current = state.and_then(|s| s.current.as_ref());
        let duration = state.and_then(|s| s.duration);
        let has_next = state.is_some_and(|s| !s.upcoming.is_empty());
        let position = if self.seeking {
            self.seek.read(cx).value().end() as f64
        } else {
            state.map_or(0., |s| s.position)
        };

        let (title, subtitle) = match current {
            None => ("Nothing playing".to_string(), String::new()),
            Some(c) => (
                c.title.clone(),
                match c.state {
                    ItemState::Preparing => "Loading…".to_string(),
                    ItemState::Failed => "Couldn’t play this song".to_string(),
                    _ => c.artist.clone().unwrap_or_default(),
                },
            ),
        };
        let playing = self.playback() == Playback::Playing;
        let toggle_label = if playing { "Pause" } else { "Play" };

        v_flex()
            .p_4()
            .gap_3()
            .border_t_1()
            .border_color(border)
            .child(
                h_flex()
                    .gap_4()
                    .child(
                        v_flex()
                            .flex_1()
                            .min_w_0()
                            .child(
                                div()
                                    .truncate()
                                    .text_lg()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .child(title),
                            )
                            .child(div().truncate().text_sm().text_color(muted).child(subtitle)),
                    )
                    .child(
                        Button::new("toggle")
                            .primary()
                            .large()
                            .icon(Icon::new(if playing {
                                IconName::Pause
                            } else {
                                IconName::Play
                            }))
                            .tooltip(toggle_label)
                            .accessibility_label(toggle_label)
                            .disabled(closed || current.is_none())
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
                    .child(Icon::new(IconName::Volume2).text_color(muted))
                    .child(
                        div().w(px(120.)).child(
                            Slider::new(&self.volume)
                                .accessibility_label("Volume")
                                .disabled(closed),
                        ),
                    ),
            )
            .child(
                h_flex()
                    .gap_3()
                    .text_sm()
                    .text_color(muted)
                    .child(format_time(position))
                    .child(
                        div().flex_1().child(
                            Slider::new(&self.seek)
                                .accessibility_label("Position in song")
                                .disabled(closed || duration.is_none()),
                        ),
                    )
                    .child(duration.map_or("--:--".to_string(), format_time)),
            )
    }
}
