//! The window: owns the engine and the model, and lays out the screens.

use crate::engine::Engine;
use crate::model::{self, Model};
use crate::protocol::{Command, Event, Playback};
use futures::{StreamExt, channel::mpsc::UnboundedReceiver};
use gpui_kit::component::{
    ActiveTheme, Disableable, Icon, Sizable,
    alert::Alert,
    button::{Button, ButtonVariants},
    h_flex,
    input::{Input, InputEvent, InputState},
    slider::{SliderEvent, SliderState},
    v_flex,
};
use gpui_kit::{
    AppContext, Context, Entity, FocusHandle, Focusable, InteractiveElement, IntoElement,
    KeyDownEvent, ParentElement, Render, Styled, Window, assets::IconName, div,
    prelude::FluentBuilder, px,
};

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
                InputEvent::PressEnter { .. } => {
                    app.submit(|query| Command::Play { query }, window, cx)
                }
                // The search buttons follow the text.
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
        }
    }

    fn on_event(&mut self, event: Event, window: &mut Window, cx: &mut Context<Self>) {
        if self.model.apply(event) {
            self.send(Command::Playlists, cx);
        }
        if let Some(name) = self.model.created()
            && model::query(&self.new_playlist.read(cx).value()) == Some(name)
        {
            self.new_playlist
                .update(cx, |s, cx| s.set_value("", window, cx));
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

    /// Space plays and pauses, unless it is being typed or a focused control uses it.
    fn on_key(&mut self, e: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let key = &e.keystroke;
        if key.key != "space" || key.modifiers.modified() || e.is_held {
            return;
        }
        // A leading space means nothing in a text field, so an empty one does not count as typing.
        let idle_field = [&self.search, &self.new_playlist].into_iter().any(|field| {
            field.read(cx).focus_handle(cx).is_focused(window) && field.read(cx).value().is_empty()
        });
        let has_song = self
            .model
            .state
            .as_ref()
            .is_some_and(|s| s.current.is_some());
        if has_song && !self.model.closed && (idle_field || self.focus.is_focused(window)) {
            cx.stop_propagation();
            self.send(Command::Toggle, cx);
        }
    }

    fn submit(
        &mut self,
        command: fn(String) -> Command,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        // Keep the text if the engine is gone.
        if self.model.closed {
            return;
        }
        let Some(query) = model::query(&self.search.read(cx).value()) else {
            return;
        };
        self.send(command(query), cx);
        self.search.update(cx, |s, cx| s.set_value("", window, cx));
    }
}

impl Render for App {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let closed = self.model.closed;
        let no_query = model::query(&self.search.read(cx).value()).is_none();
        let theme = cx.theme();
        let (background, foreground) = (theme.background, theme.foreground);
        v_flex()
            .size_full()
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::on_key))
            .bg(background)
            .text_color(foreground)
            .child(
                h_flex()
                    .p_4()
                    .gap_2()
                    .child(
                        Input::new(&self.search)
                            .large()
                            .prefix(Icon::new(IconName::Search))
                            .flex_1(),
                    )
                    .child(
                        Button::new("play-search")
                            .primary()
                            .large()
                            .icon(Icon::new(IconName::Play))
                            .label("Play")
                            .disabled(closed || no_query)
                            .on_click(cx.listener(|app, _, window, cx| {
                                app.submit(|query| Command::Play { query }, window, cx)
                            })),
                    )
                    .child(
                        Button::new("enqueue-search")
                            .large()
                            .icon(Icon::new(IconName::Plus))
                            .label("Add to queue")
                            .disabled(closed || no_query)
                            .on_click(cx.listener(|app, _, window, cx| {
                                app.submit(|query| Command::Enqueue { query }, window, cx)
                            })),
                    ),
            )
            .when(closed, |el| {
                el.child(
                    Alert::warning("closed", "The player stopped. Close and reopen Soundbound.")
                        .banner(),
                )
            })
            .when_some(self.model.error.clone(), |el, message| {
                el.child(
                    div()
                        .flex_shrink_0()
                        .max_h(px(96.))
                        .overflow_hidden()
                        .child(
                            Alert::error("error", message)
                                .banner()
                                .on_close(cx.listener(|app, _, _, cx| {
                                    app.model.error = None;
                                    cx.notify();
                                })),
                        ),
                )
            })
            .child(
                h_flex()
                    .flex_1()
                    .min_h_0()
                    .items_stretch()
                    .child(self.playlist_view(cx))
                    .child(
                        v_flex()
                            .flex_1()
                            .min_w_0()
                            .min_h_0()
                            .child(self.queue_view(cx)),
                    ),
            )
            .child(self.player_bar(cx))
    }
}
