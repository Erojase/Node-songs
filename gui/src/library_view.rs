//! History, Most played and Offline: lists the app keeps itself, shown like playlists. Also the menu parts they share.

use crate::app::App;
use crate::cover::{record, thumb};
use crate::model::clean_title;
use crate::protocol::{Command, LibraryKind, LibrarySong};
use gpui_kit::component::{
    ActiveTheme, Disableable, Icon, Sizable,
    button::{Button, ButtonVariants},
    h_flex,
    menu::{DropdownMenu, PopupMenu, PopupMenuItem},
    spinner::Spinner,
    v_flex,
};
use gpui_kit::{
    AnyElement, Context, FontWeight, InteractiveElement, IntoElement, ParentElement,
    StatefulInteractiveElement, Styled, WeakEntity, Window, assets::IconName, div,
    prelude::FluentBuilder, px,
};

pub const LIBRARY: [LibraryKind; 3] = [LibraryKind::History, LibraryKind::Most, LibraryKind::Offline];

pub fn title(kind: LibraryKind) -> &'static str {
    match kind {
        LibraryKind::History => "History",
        LibraryKind::Most => "Most played",
        LibraryKind::Offline => "Offline",
    }
}

pub fn icon(kind: LibraryKind) -> IconName {
    match kind {
        LibraryKind::History => IconName::Clock,
        LibraryKind::Most => IconName::TrendingUp,
        LibraryKind::Offline => IconName::Download,
    }
}

fn empty_hint(kind: LibraryKind) -> &'static str {
    match kind {
        LibraryKind::History => "Songs you play show up here.",
        LibraryKind::Most => "Listen to a few songs and your favourites show up here.",
        LibraryKind::Offline => "Songs you play are downloaded and show up here.",
    }
}

/// A menu row that acts on the app.
pub fn menu_item(
    app: &WeakEntity<App>,
    label: impl Into<gpui_kit::SharedString>,
    run: impl Fn(&mut App, &mut Window, &mut Context<App>) + 'static,
) -> PopupMenuItem {
    let app = app.clone();
    PopupMenuItem::new(label).on_click(move |_, window, cx| {
        // Fails only when the window is gone.
        let _ = app.update(cx, |app, cx| run(app, window, cx));
    })
}

/// The "⋯" button of a row or a header.
pub fn more_button(id: impl Into<gpui_kit::ElementId>, label: &'static str) -> Button {
    Button::new(id)
        .ghost()
        .small()
        .icon(Icon::new(IconName::Ellipsis))
        .tooltip(label)
        .accessibility_label(label)
}

/// One entry per playlist, to put this song in it.
pub fn add_to_playlist(
    menu: PopupMenu,
    app: &WeakEntity<App>,
    song: &str,
    link: Option<&str>,
    cx: &gpui_kit::App,
) -> PopupMenu {
    let names: Vec<String> = app
        .upgrade()
        .map(|app| app.read(cx).model.playlists.iter().map(|p| p.name.clone()).collect())
        .unwrap_or_default();
    let menu = menu.label("Add to playlist").scrollable(true).max_h(px(320.));
    if names.is_empty() {
        return menu.item(PopupMenuItem::new("No playlists yet").disabled(true));
    }
    names.into_iter().fold(menu, |menu, name| {
        let (song, link) = (song.to_string(), link.map(str::to_string));
        menu.item(menu_item(app, name.clone(), move |app, _, cx| {
            let command = Command::PlaylistAdd {
                name: name.clone(),
                song: song.clone(),
                link: link.clone(),
            };
            app.send(command, cx);
        }))
    })
}

impl App {
    pub fn show_library(&mut self, kind: LibraryKind, window: &mut Window, cx: &mut Context<Self>) {
        self.name_playlist(None, window, cx);
        self.open_library = Some(kind);
        self.send(Command::Library { kind }, cx);
    }

    pub fn library_songs(&self, kind: LibraryKind, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let muted = cx.theme().muted_foreground;
        let closed = self.model.closed;
        // The answer to an earlier list can still be here.
        let songs = self
            .model
            .library
            .as_ref()
            .filter(|l| l.kind == kind)
            .map(|l| l.songs.as_slice());
        let empty = songs.is_none_or(<[_]>::is_empty);
        let play = move |shuffle| {
            move |app: &mut App, cx: &mut Context<App>| {
                let id = None;
                app.send(Command::LibraryPlay { kind, id, shuffle }, cx);
            }
        };
        let header = h_flex()
            .gap_2()
            .child(
                Button::new("back")
                    .ghost()
                    .small()
                    .icon(Icon::new(IconName::ArrowLeft))
                    .tooltip("All playlists")
                    .accessibility_label("All playlists")
                    .on_click(cx.listener(|app, _, _, cx| {
                        app.open_library = None;
                        cx.notify();
                    })),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(title(kind)),
            )
            .into_any_element();
        let actions = h_flex()
            .px_2()
            .gap_2()
            .child(
                Button::new("play-library")
                    .small()
                    .icon(Icon::new(IconName::Play))
                    .label("Play")
                    .disabled(closed || empty)
                    .on_click(cx.listener(move |app, _, _, cx| play(false)(app, cx))),
            )
            .child(
                Button::new("shuffle-library")
                    .small()
                    .icon(Icon::new(IconName::Shuffle))
                    .label("Shuffle")
                    .disabled(closed || empty)
                    .on_click(cx.listener(move |app, _, _, cx| play(true)(app, cx))),
            )
            .into_any_element();
        let body = match songs {
            None => h_flex()
                .px_2()
                .gap_2()
                .text_color(muted)
                .child(Spinner::new().color(muted).small())
                .child("Loading…")
                .into_any_element(),
            // shortcut: every row is built, virtualize if Offline grows to thousands
            Some(songs) => v_flex()
                .id("library-songs")
                .flex_1()
                .min_h_0()
                .overflow_y_scroll()
                .p_1()
                .gap_1()
                .when(songs.is_empty(), |el| {
                    el.child(
                        v_flex()
                            .items_center()
                            .py_6()
                            .gap_4()
                            .text_center()
                            .child(record(cx).size_20())
                            .child(div().text_sm().text_color(muted).child(empty_hint(kind))),
                    )
                })
                .children(songs.iter().map(|song| self.library_row(kind, song, cx)))
                .into_any_element(),
        };
        vec![header, actions, body]
    }

    fn library_row(
        &self,
        kind: LibraryKind,
        song: &LibrarySong,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let row_bg = cx.theme().secondary;
        let title = clean_title(&song.name);
        let title = match &song.artist {
            Some(artist) => format!("{title} · {artist}"),
            None => title,
        };
        let app = cx.entity().downgrade();
        let id = song.id.clone();
        let (name, link) = (song.name.clone(), song.link.clone());
        h_flex()
            .flex_shrink_0()
            .gap_1()
            .rounded_md()
            .bg(row_bg)
            .child(
                Button::new(gpui_kit::SharedString::from(format!("library-{}", song.id)))
                    .ghost()
                    .flex_1()
                    .min_w_0()
                    .h_11()
                    .px_1()
                    .accessibility_label(format!("Play {title}"))
                    .disabled(self.model.closed)
                    .child(
                        h_flex()
                            .w_full()
                            .min_w_0()
                            .gap_3()
                            .child(thumb(self.model.cover(song.link.as_deref()), cx))
                            .child(div().flex_1().min_w_0().truncate().child(title)),
                    )
                    .on_click(cx.listener(move |app, _, window, cx| {
                        let id = Some(id.clone());
                        let shuffle = false;
                        app.send(Command::LibraryPlay { kind, id, shuffle }, cx);
                        app.keep_focus(window, cx);
                    })),
            )
            .child(
                more_button(
                    gpui_kit::SharedString::from(format!("library-more-{}", song.id)),
                    "Add to playlist",
                )
                .dropdown_menu(move |menu, _, cx| {
                    add_to_playlist(menu, &app, &name, link.as_deref(), cx)
                }),
            )
            .into_any_element()
    }
}
