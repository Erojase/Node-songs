//! The songs a search found: choose one to play it, or queue several.

use crate::app::App;
use crate::model::{clean_title, format_time};
use crate::protocol::{Command, SearchResult};
use gpui_kit::component::{
    ActiveTheme, Disableable, Icon, Sizable,
    button::{Button, ButtonVariants},
    h_flex,
    spinner::Spinner,
    v_flex,
};
use gpui_kit::{
    AnyElement, Context, FontWeight, InteractiveElement, IntoElement, ParentElement,
    StatefulInteractiveElement, Styled, assets::IconName, div, prelude::FluentBuilder, px,
};

impl App {
    pub fn results_view(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let muted = cx.theme().muted_foreground;
        let searching = self.model.searching.as_ref();
        let results = self.model.results.as_ref().filter(|_| searching.is_none());
        let heading = match (searching, results) {
            (Some(query), _) => format!("Searching for “{query}”…"),
            (None, Some(results)) => format!("Results for “{}”", results.query),
            (None, None) => String::new(),
        };

        v_flex()
            .flex_1()
            .min_h_0()
            .child(
                h_flex()
                    .flex_shrink_0()
                    .px_4()
                    .py_2()
                    .gap_2()
                    .child(
                        Button::new("close-results")
                            .ghost()
                            .small()
                            .icon(Icon::new(IconName::ArrowLeft))
                            .label("Back")
                            .tooltip("Back to the current song (Esc)")
                            .on_click(cx.listener(|app, _, window, cx| app.go_back(window, cx))),
                    )
                    .when(searching.is_some(), |el| {
                        el.child(Spinner::new().color(muted).small())
                    })
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(heading),
                    ),
            )
            .when_some(results, |el, results| {
                let songs = results.songs.iter().enumerate();
                el.child(
                    v_flex()
                        .id("results")
                        .flex_1()
                        .min_h_0()
                        .overflow_y_scroll()
                        .px_4()
                        .pb_2()
                        .gap_1()
                        .children(songs.map(|(index, song)| self.result_row(index, song, cx))),
                )
            })
    }

    fn result_row(&self, index: usize, song: &SearchResult, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme();
        let (muted, accent, row_bg) = (theme.muted_foreground, theme.primary, theme.secondary);
        let closed = self.model.closed;
        let title = clean_title(&song.title);
        let (icon, tip) = if song.queued {
            (
                Icon::new(IconName::Check).text_color(accent),
                "Added to queue",
            )
        } else {
            (Icon::new(IconName::Plus), "Add to queue")
        };
        let (play, enqueue) = (song.clone(), song.clone());

        h_flex()
            .flex_shrink_0()
            .pr_1()
            .gap_1()
            .rounded_md()
            .bg(row_bg)
            .child(
                Button::new(("result", index))
                    .ghost()
                    .flex_1()
                    .min_w_0()
                    .h(px(48.))
                    .px_3()
                    .accessibility_label(match &song.artist {
                        Some(artist) => format!("Play {title}, {artist}"),
                        None => format!("Play {title}"),
                    })
                    .disabled(closed)
                    .child(
                        h_flex()
                            .w_full()
                            .min_w_0()
                            .gap_3()
                            .child(
                                v_flex()
                                    .flex_1()
                                    .min_w_0()
                                    .items_start()
                                    .child(div().w_full().truncate().child(title))
                                    .children(song.artist.clone().map(|artist| {
                                        div()
                                            .w_full()
                                            .truncate()
                                            .text_sm()
                                            .text_color(muted)
                                            .child(artist)
                                    })),
                            )
                            .children(song.duration_sec.map(|seconds| {
                                div()
                                    .flex_shrink_0()
                                    .text_sm()
                                    .text_color(muted)
                                    .child(format_time(seconds))
                            })),
                    )
                    .on_click(cx.listener(move |app, _, window, cx| {
                        let (query, link) = (play.title.clone(), play.link.clone());
                        app.send(Command::Play { query, link }, cx);
                        app.keep_focus(window, cx);
                    })),
            )
            .child(
                Button::new(("enqueue-result", index))
                    .ghost()
                    .icon(icon)
                    .tooltip(tip)
                    .accessibility_label(tip)
                    .disabled(closed)
                    .on_click(cx.listener(move |app, _, _, cx| {
                        let (query, link) = (enqueue.title.clone(), enqueue.link.clone());
                        app.send(Command::Enqueue { query, link }, cx);
                    })),
            )
            .into_any_element()
    }
}
