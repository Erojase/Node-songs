//! The current song: alone in the middle before anything plays, then in the right bar above the queue.

use crate::app::App;
use crate::cover::{open_width, record, sleeve, sleeve_in, sleeve_size};
use crate::model::clean_title;
use crate::protocol::{ItemState, Playback};
use crate::theme::display_font;
use gpui_kit::component::{ActiveTheme, Icon, Sizable, h_flex, v_flex};
use gpui_kit::{
    AnyElement, Context, FontWeight, IntoElement, ParentElement, SharedString,
    Styled, Window, assets::IconName, div, prelude::FluentBuilder, px, relative, rems, retain_all,
};

impl App {
    /// The current song and what follows it.
    pub fn side_bar(&self, window: &Window, cx: &mut Context<Self>) -> impl IntoElement {
        let current = self.model.state.as_ref().and_then(|s| s.current.as_ref());
        let link = current.and_then(|c| c.link.as_deref());
        v_flex()
            .size_full()
            // Frees the decoded covers when the song changes.
            .image_cache(retain_all(SharedString::from(format!(
                "covers-bar-{}",
                link.unwrap_or_default()
            ))))
            .min_h_0()
            .bg(cx.theme().sidebar)
            // With only a queue there is no song to show; the main area says how to start it.
            .map(|el| match current {
                Some(_) => el.child(self.now_playing(window, cx)),
                None => el.pt_3(),
            })
            .child(self.queue_view(cx))
    }

    /// The main area when there are no results or lyrics to show.
    pub fn home_view(&self, cx: &mut Context<Self>) -> impl IntoElement {
        v_flex()
            .flex_1()
            .items_center()
            .justify_center()
            .px_6()
            .gap_4()
            .text_center()
            .child(record(cx).size_20())
            .child(
                div()
                    .text_color(cx.theme().muted_foreground)
                    .child(self.model.start_hint()),
            )
    }

    pub fn now_playing(&self, window: &Window, cx: &mut Context<Self>) -> AnyElement {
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

        // Alone in the window it is the invitation to start, so it is centred.
        let alone = self.model.empty();
        let size = if alone {
            sleeve_size(window.viewport_size())
        } else {
            // The sleeve, its record out, fills the right bar.
            sleeve_in(self.bar_width(2, window, cx) - px(24.)).clamp(px(112.), px(288.))
        };
        let out = current.is_some() && self.model.can_toggle();
        let cover = self.model.cover(current.and_then(|c| c.link.as_deref()));

        let title = div()
            .font_family(display_font(cx))
            .font_weight(FontWeight::BOLD)
            .line_height(relative(1.15))
            .map(|el| match f32::from(size) {
                _ if !alone => el.text_lg(),
                260.0.. => el.text_size(rems(2.5)),
                200.0.. => el.text_3xl(),
                _ => el.text_2xl(),
            })
            .line_clamp(3)
            .text_ellipsis()
            .child(title);
        let words = v_flex()
            .min_w_0()
            .gap_2()
            .child(title)
            .when_some(subtitle, |el, text| {
                // Hints wrap; an artist name stays on one line.
                let line = div().text_color(muted).child(text);
                el.child(if current.is_some() {
                    line.truncate()
                } else {
                    line.max_w_96()
                })
            })
            .when_some(status, |el, (icon, text, color)| {
                el.child(
                    h_flex()
                        .pt_1()
                        .gap_2()
                        .text_sm()
                        .text_color(color)
                        .child(Icon::new(icon).small())
                        .child(text),
                )
            });

        let art = sleeve(cover, size, out, cx);
        if alone {
            v_flex()
                .flex_1()
                .items_center()
                .justify_center()
                .px_6()
                .gap_6()
                .child(art)
                .child(words.items_center().text_center())
                .into_any_element()
        } else {
            v_flex()
                .flex_shrink_0()
                .px_3()
                .py_4()
                .gap_3()
                .items_center()
                .child(div().flex_shrink_0().w(open_width(size)).child(art))
                .child(words.w_full().items_center().text_center())
                .into_any_element()
        }
    }
}
