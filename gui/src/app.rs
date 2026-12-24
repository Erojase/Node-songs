//! The window: owns the engine and the model, and lays out the screens.

use crate::cover::record;
use crate::engine::Engine;
use crate::model::{self, Model};
use crate::playlist_view::sidebar_width;
use crate::protocol::{Command, Event, Playback};
use crate::theme::display_font;
use futures::{StreamExt, channel::mpsc::UnboundedReceiver};
use gpui_kit::component::{
    ActiveTheme, Disableable, Icon, Sizable,
    alert::Alert,
    button::Button,
    h_flex,
    input::{Input, InputEvent, InputState},
    slider::{SliderEvent, SliderState},
    v_flex,
};
use gpui_kit::{
    AppContext, Context, Entity, FocusHandle, Focusable, FontWeight, InteractiveElement,
    IntoElement, KeyDownEvent, ParentElement, Render, ScrollHandle, Styled, Task, Window,
    assets::IconName, div, prelude::FluentBuilder, px, retain_all,
};
use std::time::Duration;

/// Long enough to read two short sentences.
const ERROR_TIME: Duration = Duration::from_secs(8);

pub struct App {
    engine: Option<Engine>,
    pub model: Model,
    search: Entity<InputState>,
    /// Focus when no control has it, so Space reaches the window.
    pub focus: FocusHandle,
    pub new_playlist: Entity<InputState>,
    /// The playlist whose songs the sidebar shows.
    pub open_playlist: Option<String>,
    pub seek: Entity<SliderState>,
    pub volume: Entity<SliderState>,
    /// True while the user drags a slider, so engine updates do not move it.
    pub seeking: bool,
    changing_volume: bool,
    pub lyrics_scroll: ScrollHandle,
    /// False once the user scrolls the lyrics, until they ask to follow the song or it changes.
    pub lyrics_follow: bool,
    /// The highlighted line.
    pub lyric_line: Option<usize>,
    /// Clears the error message. Replacing it cancels the previous timer.
    error_timer: Option<Task<()>>,
}

impl App {
    pub fn new(
        engine: std::io::Result<(Engine, UnboundedReceiver<Event>)>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Search for a song…"));
        let new_playlist = cx.new(|cx| InputState::new(window, cx).placeholder("New playlist…"));
        let seek = cx.new(|_| SliderState::new());
        let volume = cx.new(|_| SliderState::new().max(100.));

        cx.subscribe_in(&search, window, |app, _, e: &InputEvent, window, cx| {
            match e {
                InputEvent::PressEnter { .. } => app.submit(window, cx),
                // The search button follows the text.
                InputEvent::Change => cx.notify(),
                _ => {}
            }
        })
        .detach();
        cx.subscribe_in(&new_playlist, window, |app, _, e: &InputEvent, _, cx| {
            if matches!(e, InputEvent::PressEnter { .. }) {
                app.create_playlist(cx);
            }
        })
        .detach();
        cx.subscribe(&seek, |app, _, e: &SliderEvent, cx| {
            app.seeking = matches!(e, SliderEvent::Change(_));
            if let SliderEvent::Release(v) = e {
                let seconds = v.end() as f64;
                app.send(Command::Seek { seconds }, cx);
            }
            cx.notify();
        })
        .detach();
        cx.subscribe(&volume, |app, _, e: &SliderEvent, cx| {
            app.changing_volume = matches!(e, SliderEvent::Change(_));
            if let SliderEvent::Release(v) = e {
                let value = v.end() as f64;
                app.send(Command::Volume { value }, cx);
            }
        })
        .detach();

        // Dropping the engine can take seconds, so do it off the UI thread and quit afterwards.
        cx.on_release(|app, cx| {
            let engine = app.engine.take();
            let stop = cx.background_executor().spawn(async move { drop(engine) });
            cx.spawn(async move |cx| {
                stop.await;
                cx.update(|cx| cx.quit());
            })
            .detach();
        })
        .detach();

        search.update(cx, |s, cx| s.focus(window, cx));

        let mut model = Model::default();
        let engine = match engine {
            Ok((mut engine, mut events)) => {
                // A dead engine is reported by the `Closed` event.
                let _ = engine.send(&Command::Playlists);
                cx.spawn_in(window, async move |app, cx| {
                    while let Some(event) = events.next().await {
                        let applied =
                            app.update_in(cx, |app, window, cx| app.on_event(event, window, cx));
                        if applied.is_err() {
                            break;
                        }
                    }
                })
                .detach();
                Some(engine)
            }
            Err(e) => {
                model.error = Some(format!("Soundbound could not start its player: {e}"));
                model.closed = true;
                None
            }
        };

        App {
            engine,
            model,
            search,
            focus: cx.focus_handle(),
            new_playlist,
            open_playlist: None,
            seek,
            volume,
            seeking: false,
            changing_volume: false,
            lyrics_scroll: ScrollHandle::new(),
            lyrics_follow: true,
            lyric_line: None,
            error_timer: None,
        }
    }

    fn on_event(&mut self, event: Event, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(event, Event::Error { .. }) {
            self.error_timer = Some(cx.spawn(async move |app, cx| {
                cx.background_executor().timer(ERROR_TIME).await;
                // Fails only when the window is gone.
                let _ = app.update(cx, |app, cx| {
                    app.model.error = None;
                    cx.notify();
                });
            }));
        }
        let found = match &event {
            Event::Results { query, .. } => Some(query.clone()),
            _ => None,
        };
        let new_lyrics = matches!(event, Event::Lyrics(_));
        if self.model.apply(event) {
            self.send(Command::Playlists, cx);
        }
        if new_lyrics {
            self.lyrics_follow = true;
            self.lyric_line = None;
            self.scroll_to_lyric();
        }
        self.follow_lyrics();
        if let Some(name) = self.model.created.take()
            && model::query(&self.new_playlist.read(cx).value()) == Some(name)
        {
            self.new_playlist
                .update(cx, |s, cx| s.set_value("", window, cx));
        }
        if let Some(query) = found
            && model::query(&self.search.read(cx).value()) == Some(query)
        {
            // A failed search keeps its text, to correct and retry.
            self.search.update(cx, |s, cx| s.set_value("", window, cx));
        }
        if let Some(state) = &self.model.state {
            // A song that ends mid-drag disables the slider, which then never sends Release.
            if state.duration.is_none() {
                self.seeking = false;
            }
            if !self.seeking {
                let (max, at) = (state.duration.unwrap_or(0.) as f32, state.position as f32);
                self.seek.update(cx, |s, cx| {
                    s.set_max(max.max(1.), window, cx);
                    s.set_value(at, window, cx);
                });
            }
            if !self.changing_volume {
                let value = state.volume as f32;
                self.volume
                    .update(cx, |s, cx| s.set_value(value, window, cx));
            }
        }
        cx.notify();
    }

    pub fn send(&mut self, command: Command, cx: &mut Context<Self>) {
        self.model.sent(&command);
        cx.notify();
        if let Some(engine) = &mut self.engine
            && engine.send(&command).is_err()
        {
            self.model.closed = true;
        }
    }

    pub fn playback(&self) -> Playback {
        self.model
            .state
            .as_ref()
            .map_or(Playback::Idle, |s| s.playback)
    }

    pub fn create_playlist(&mut self, cx: &mut Context<Self>) {
        if self.model.closed || self.model.creating.is_some() {
            return;
        }
        let Some(name) = model::query(&self.new_playlist.read(cx).value()) else {
            return;
        };
        self.send(Command::PlaylistCreate { name }, cx);
    }

    /// Leaves the search results, or else the lyrics.
    pub fn go_back(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.model.browsing() {
            self.model.close_search();
        } else {
            self.send(Command::Lyrics { open: false }, cx);
        }
        self.keep_focus(window, cx);
        cx.notify();
    }

    /// After a view went away: its focused control went with it, and Space must keep working.
    pub fn keep_focus(&self, window: &mut Window, cx: &mut Context<Self>) {
        let in_field = [&self.search, &self.new_playlist]
            .into_iter()
            .any(|field| field.read(cx).focus_handle(cx).is_focused(window));
        if !in_field {
            self.focus.focus(window, cx);
        }
    }

    /// Escape goes back. Space plays and pauses, unless it is being typed or a focused control uses it.
    fn on_key(&mut self, e: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let key = &e.keystroke;
        if key.key == "escape" && (self.model.browsing() || self.model.lyrics_shown()) {
            cx.stop_propagation();
            self.go_back(window, cx);
            return;
        }
        if self.model.lyrics_shown()
            && self.focus.is_focused(window)
            && self.scroll_lyrics(&key.key)
        {
            cx.stop_propagation();
            cx.notify();
            return;
        }
        if key.key != "space" || key.modifiers.modified() || e.is_held {
            return;
        }
        // A leading space means nothing in a text field, so an empty one does not count as typing.
        let idle_field = [&self.search, &self.new_playlist].into_iter().any(|field| {
            field.read(cx).focus_handle(cx).is_focused(window) && field.read(cx).value().is_empty()
        });
        if self.model.can_toggle() && (idle_field || self.focus.is_focused(window)) {
            cx.stop_propagation();
            self.send(Command::Toggle, cx);
        }
    }

    fn submit(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.model.closed {
            return;
        }
        let Some(query) = model::query(&self.search.read(cx).value()) else {
            return;
        };
        // The button is disabled once the text goes; the field keeps the focus useful.
        self.search.update(cx, |s, cx| s.focus(window, cx));
        if self.model.searching.as_ref() != Some(&query) {
            self.send(Command::Search { query }, cx);
        }
    }
}

impl Render for App {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let closed = self.model.closed;
        let no_query = model::query(&self.search.read(cx).value()).is_none();
        let theme = cx.theme();
        let (background, foreground) = (theme.background, theme.foreground);
        let popover = theme.popover;
        v_flex()
            .size_full()
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::on_key))
            .bg(background)
            .text_color(foreground)
            .child(
                h_flex()
                    .py_4()
                    .pr_6()
                    .child(
                        h_flex()
                            .map(|el| sidebar_width(el, window))
                            .flex_shrink_0()
                            .px_4()
                            .gap_2()
                            .text_xl()
                            .font_family(display_font(cx))
                            .font_weight(FontWeight::BOLD)
                            .child(record(cx).size_7())
                            .child("Soundbound"),
                    )
                    .child(
                        h_flex()
                            .flex_1()
                            .min_w_0()
                            .pl_6()
                            .gap_2()
                            .child(
                                Input::new(&self.search)
                                    .large()
                                    .prefix(Icon::new(IconName::Search))
                                    .flex_1(),
                            )
                            .child(
                                Button::new("search")
                                    .large()
                                    .h_11()
                                    .label("Search")
                                    .disabled(closed || no_query)
                                    .on_click(
                                        cx.listener(|app, _, window, cx| app.submit(window, cx)),
                                    ),
                            ),
                    ),
            )
            .when(closed, |el| {
                el.child(
                    Alert::warning("closed", "The player stopped. Close and reopen Soundbound.")
                        .banner(),
                )
            })
            .child(
                h_flex()
                    .flex_1()
                    .min_h_0()
                    .items_stretch()
                    .child(self.playlist_view(window, cx))
                    .child(
                        v_flex()
                            .flex_1()
                            .min_w_0()
                            .min_h_0()
                            .relative()
                            // Frees the decoded covers when the view changes.
                            .image_cache(retain_all(if self.model.searching.is_some() {
                                "covers-searching"
                            } else if self.model.browsing() {
                                "covers-results"
                            } else {
                                "covers-now"
                            }))
                            .map(|el| {
                                if self.model.browsing() {
                                    return el.child(self.results_view(cx));
                                }
                                if let Some(lyrics) = &self.model.lyrics {
                                    return el.child(self.lyrics_view(lyrics, cx));
                                }
                                el.child(self.now_playing(window, cx))
                                    .when(!self.model.empty(), |el| el.child(self.queue_view(cx)))
                            })
                            // Floats over the queue, so it never moves the layout.
                            .when_some(self.model.error.clone(), |el, message| {
                                el.child(
                                    h_flex()
                                        .absolute()
                                        .bottom_3()
                                        .left_4()
                                        .right_4()
                                        .justify_center()
                                        .child(
                                            div()
                                                .min_w_0()
                                                .max_w(px(420.))
                                                .occlude()
                                                .rounded_md()
                                                .bg(popover)
                                                .shadow_lg()
                                                .child(
                                                    Alert::error("error", message)
                                                        .small()
                                                        .on_close(cx.listener(|app, _, _, cx| {
                                                            app.model.error = None;
                                                            cx.notify();
                                                        })),
                                                ),
                                        ),
                                )
                            }),
                    ),
            )
            .child(self.player_bar(cx))
    }
}
