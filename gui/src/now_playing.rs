//! The current song, large, above the queue.

use crate::app::App;
use crate::model::clean_title;
use crate::protocol::{ItemState, Playback};
use gpui_kit::component::{ActiveTheme, Icon, Sizable, h_flex, v_flex};
use gpui_kit::{
    Context, FontWeight, IntoElement, ParentElement, Styled, Window, assets::IconName, div,
    prelude::FluentBuilder, px, relative,
};

impl App {
    pub fn now_playing(&self, window: &Window, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let (muted, accent, danger) = (theme.muted_foreground, theme.primary, theme.danger);
        let closed = self.model.closed;
        let state = self.model.state.as_ref();
        let current = state.and_then(|s| s.current.as_ref());

        let title = match current {
            Some(c) => clean_title(&c.title),
            None if closed => "Nothing playing".to_string(),
            None if state.is_none() => "Starting…".to_string(),
            None => "What do you want to hear?".to_string(),
        };
        let subtitle = match current {
            Some(c) => c.artist.clone(),
            None if closed || state.is_none() => None,
            None => Some(self.model.start_hint().to_string()),
        };
        let status = current.filter(|_| !closed).and_then(|c| match c.state {
            ItemState::Preparing => Some((IconName::Search, "Finding this song…", muted)),
            ItemState::Failed => Some((IconName::CircleAlert, "Couldn’t play this song", danger)),
            _ => match self.playback() {
                Playback::Playing => Some((IconName::Volume2, "Playing", accent)),
                Playback::Paused => Some((IconName::Pause, "Paused", muted)),
                Playback::Idle => None,
            },
        });

        let wide = window.viewport_size().width >= px(800.);

        v_flex()
            .flex_shrink_0()
            // Then this is all there is, so it takes the whole centre.
            .when(self.model.empty(), |el| {
                el.flex_1().items_center().justify_center().text_center()
            })
            .px_6()
            .pt_4()
            .pb_5()
            .gap_1()
            .child(
                div()
                    .map(|el| if wide { el.text_3xl() } else { el.text_2xl() })
                    .line_height(relative(1.25))
                    .font_weight(FontWeight::BOLD)
                    .line_clamp(2)
                    .text_ellipsis()
                    .child(title),
            )
            .when_some(subtitle, |el, text| {
                // Hints wrap; an artist name stays on one line.
                let line = div().text_color(muted).child(text);
                el.child(if current.is_some() {
                    line.truncate()
                } else {
                    line
                })
            })
            .when_some(status, |el, (icon, text, color)| {
                el.child(
                    h_flex()
                        .pt_2()
                        .gap_2()
                        .text_sm()
                        .text_color(color)
                        .child(Icon::new(icon).small())
                        .child(text),
                )
            })
    }
}
