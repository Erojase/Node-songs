//! The songs a search found: choose one to play it, or queue several.

use crate::app::App;
use crate::cover::thumb;
use crate::library_view::{add_to_playlist, more_button};
use crate::model::{clean_title, format_time};
use crate::protocol::{Command, SearchResult};
use gpui_kit::component::{
    ActiveTheme, Disableable, Icon, Sizable,
    button::{Button, ButtonVariants},
    h_flex,
    menu::DropdownMenu,
    spinner::Spinner,
    v_flex,
};
use gpui_kit::{
    AnyElement, Context, Div, FontWeight, InteractiveElement, IntoElement, ParentElement,
    StatefulInteractiveElement, Styled, assets::IconName, div, prelude::FluentBuilder, relative,
};

impl App {
    pub fn results_view(&self, cx: &mut Context<Self>) -> impl IntoElement {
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
            .child(self.back_bar(heading, searching.is_some(), cx))
            .when(searching.is_some(), |el| {
                // The shape of the answer.
                el.child(
                    v_flex()
                        .flex_1()
                        .min_h_0()
                        .overflow_hidden()
                        .px_6()
                        .pt_1()
                        .gap_1()
                        .children((0..8).map(|row| loading_row(row, cx))),
                )
            })
            .when_some(results, |el, results| {
                let songs = results.songs.iter().enumerate();
                el.child(
                    v_flex()
                        .id("results")
                        .flex_1()
                        .min_h_0()
                        .overflow_y_scroll()
                        .px_6()
                        .pt_1() // room for the focus ring
                        .pb_4()
                        .gap_1()
                        .children(songs.map(|(index, song)| self.result_row(index, song, cx))),
                )
            })
    }

    /// The top row of a view that covers the current song.
    pub fn back_bar(&self, heading: String, loading: bool, cx: &mut Context<Self>) -> Div {
        let muted = cx.theme().muted_foreground;
        h_flex()
            .flex_shrink_0()
            .px_4()
            .py_2()
            .gap_2()
            .child(
                Button::new("back-to-song")
                    .ghost()
                    .small()
                    .icon(Icon::new(IconName::ArrowLeft))
                    .label("Back")
                    .tooltip("Back (Esc)")
                    .on_click(cx.listener(|app, _, window, cx| app.go_back(window, cx))),
            )
            .when(loading, |el| el.child(Spinner::new().color(muted).small()))
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(heading),
            )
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
        let app = cx.entity().downgrade();
        let (name, link) = (song.title.clone(), song.link.clone());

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
                    .h_12()
                    .pl_1()
                    .pr_3()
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
                            .child(thumb(self.model.cover(Some(&song.link)), cx))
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
            .child(
                more_button(("result-more", index), "Add to playlist")
                    .disabled(closed)
                    .dropdown_menu(move |menu, _, cx| {
                        add_to_playlist(menu, &app, &name, Some(&link), cx)
                    }),
            )
            .into_any_element()
    }
}

fn loading_row(row: usize, cx: &Context<App>) -> Div {
    let theme = cx.theme();
    let bar = |width: f32| {
        div()
            .h_2()
            .rounded_sm()
            .bg(theme.secondary_active)
            .w(relative(width))
    };
    h_flex()
        .flex_shrink_0()
        .h_12()
        .px_1()
        .gap_3()
        .rounded_md()
        .bg(theme.secondary)
        .child(
            div()
                .size_9()
                .flex_shrink_0()
                .rounded_sm()
                .bg(theme.secondary_active),
        )
        .child(
            v_flex()
                .flex_1()
                .gap_2()
                .child(bar([0.55, 0.4, 0.65][row % 3]))
                .child(bar(0.2)),
        )
}
