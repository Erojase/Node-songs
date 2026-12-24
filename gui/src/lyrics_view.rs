//! The lyrics of the current song. Timed ones follow playback.

use crate::app::App;
use crate::model::{clean_title, lyrics_error};
use crate::protocol::{Command, Lyrics};
use gpui_kit::component::{
    ActiveTheme, Icon, Sizable, button::Button, h_flex, spinner::Spinner, v_flex,
};
use gpui_kit::{
    AnyElement, Context, FontWeight, InteractiveElement, IntoElement, ParentElement,
    StatefulInteractiveElement, Styled, Window, assets::IconName, div, prelude::FluentBuilder, px,
};

/// Sung lines kept in view above the current one.
const LINES_ABOVE: usize = 3;

impl App {
    pub fn toggle_lyrics(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.model.lyrics_shown() {
            return self.go_back(window, cx);
        }
        self.model.close_search();
        self.model.settings_open = false;
        self.send(Command::Lyrics { open: true }, cx);
        // The view takes the focus, so Space plays and the arrow keys scroll.
        self.focus.focus(window, cx);
    }

    /// Keeps the current line in view, unless the user scrolled away from it.
    pub fn follow_lyrics(&mut self) {
        let line = self.model.lyric_line();
        if line != self.lyric_line {
            self.lyric_line = line;
            if self.lyrics_follow {
                self.scroll_to_lyric();
            }
        }
    }

    pub fn scroll_to_lyric(&self) {
        let top = self.lyric_line.unwrap_or(0).saturating_sub(LINES_ABOVE);
        self.lyrics_scroll.scroll_to_top_of_item(top);
    }

    /// Arrow and page keys. Returns false for any other key.
    pub fn scroll_lyrics(&mut self, key: &str) -> bool {
        let page = self.lyrics_scroll.bounds().size.height * 0.8;
        let by = match key {
            "up" => px(60.),
            "down" => px(-60.),
            "pageup" => page,
            "pagedown" => -page,
            _ => return false,
        };
        let mut offset = self.lyrics_scroll.offset();
        offset.y = (offset.y + by).clamp(-self.lyrics_scroll.max_offset().y, px(0.));
        self.lyrics_scroll.set_offset(offset);
        self.lyrics_follow = false;
        true
    }

    pub fn lyrics_view(&self, lyrics: &Lyrics, cx: &mut Context<Self>) -> impl IntoElement {
        let state = self.model.state.as_ref();
        let current = state.and_then(|s| s.current.as_ref());
        let heading = current.map_or("Lyrics".to_string(), |c| clean_title(&c.title));
        let timed =
            matches!(lyrics, Lyrics::Ready { lines, .. } if lines.iter().any(|l| l.time.is_some()));

        v_flex()
            .flex_1()
            .min_h_0()
            .child(
                self.back_bar(heading, false, cx)
                    .when(timed && !self.lyrics_follow, |el| {
                        el.child(
                            Button::new("follow-lyrics")
                                .small()
                                .label("Follow song")
                                .tooltip("Scroll with the music again")
                                .on_click(cx.listener(|app, _, window, cx| {
                                    app.lyrics_follow = true;
                                    app.scroll_to_lyric();
                                    app.keep_focus(window, cx);
                                    cx.notify();
                                })),
                        )
                    }),
            )
            .child(match lyrics {
                Lyrics::Waiting if current.is_none() => {
                    self.lyrics_notice("Play a song to see its lyrics.", cx)
                }
                Lyrics::Waiting => self.lyrics_loading("Finding this song…", cx),
                Lyrics::Loading => self.lyrics_loading("Looking up lyrics…", cx),
                Lyrics::Missing => self.lyrics_notice("No lyrics found for this song.", cx),
                Lyrics::Failed { message } => v_flex()
                    .child(self.lyrics_notice(lyrics_error(message), cx))
                    .child(
                        h_flex().px_6().child(
                            Button::new("retry-lyrics")
                                .small()
                                .icon(Icon::new(IconName::RefreshCw))
                                .label("Try again")
                                .on_click(cx.listener(|app, _, window, cx| {
                                    app.send(Command::Lyrics { open: true }, cx);
                                    app.focus.focus(window, cx);
                                })),
                        ),
                    )
                    .into_any_element(),
                Lyrics::Ready { lines, .. } if lines.is_empty() => {
                    self.lyrics_notice("This song is instrumental.", cx)
                }
                Lyrics::Ready {
                    title,
                    artist,
                    lines,
                } => {
                    let theme = cx.theme();
                    let (muted, accent) = (theme.muted_foreground, theme.primary);
                    v_flex()
                        .flex_1()
                        .min_h_0()
                        // The match is a guess, so say which song it is.
                        .child(
                            div()
                                .px_6()
                                .pb_2()
                                .text_sm()
                                .text_color(muted)
                                .truncate()
                                .child(format!("{title} · {artist} · from LRCLIB")),
                        )
                        .child(
                            v_flex()
                                .id("lyrics")
                                .flex_1()
                                .min_h_0()
                                .overflow_y_scroll()
                                .track_scroll(&self.lyrics_scroll)
                                .on_scroll(cx.listener(|app, _, _, cx| {
                                    app.lyrics_follow = false;
                                    cx.notify();
                                }))
                                .px_6()
                                .pb_6()
                                .text_lg()
                                .font_weight(FontWeight::MEDIUM)
                                .children(lines.iter().enumerate().map(|(index, line)| {
                                    div()
                                        .id(("lyric", index))
                                        .flex_shrink_0()
                                        .py_1()
                                        .when_some(line.time, |el, seconds| {
                                            el.cursor_pointer()
                                                .hover(|s| s.text_color(accent))
                                                .on_click(cx.listener(move |app, _, window, cx| {
                                                    app.lyrics_follow = true;
                                                    app.send(Command::Seek { seconds }, cx);
                                                    app.keep_focus(window, cx);
                                                }))
                                        })
                                        .when(timed, |el| {
                                            el.text_color(if self.lyric_line == Some(index) {
                                                accent
                                            } else {
                                                muted
                                            })
                                        })
                                        // An empty line between verses keeps its height.
                                        .child(if line.text.is_empty() {
                                            "\u{a0}".to_string()
                                        } else {
                                            line.text.clone()
                                        })
                                })),
                        )
                        .into_any_element()
                }
            })
    }

    fn lyrics_notice(&self, text: &'static str, cx: &Context<Self>) -> AnyElement {
        div()
            .px_6()
            .py_2()
            .text_color(cx.theme().muted_foreground)
            .child(text)
            .into_any_element()
    }

    fn lyrics_loading(&self, text: &'static str, cx: &Context<Self>) -> AnyElement {
        let muted = cx.theme().muted_foreground;
        h_flex()
            .px_6()
            .py_2()
            .gap_2()
            .text_color(muted)
            .child(Spinner::new().color(muted).small())
            .child(text)
            .into_any_element()
    }
}
