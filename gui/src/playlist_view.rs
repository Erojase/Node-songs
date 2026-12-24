//! The playlists sidebar: the list of playlists, or the songs of the open one.

use crate::app::{App, Naming};
use crate::library_view::{LIBRARY, icon as library_icon, menu_item, more_button, title};
use crate::cover::{record, thumb};
use crate::model::song_count;
use crate::protocol::{Command, PlaylistView};
use crate::queue_view::song_row;
use gpui_kit::component::{
    ActiveTheme, Disableable, Icon, Sizable, WindowExt,
    button::{Button, ButtonVariant, ButtonVariants},
    dialog::DialogButtonProps,
    h_flex,
    input::Input,
    menu::DropdownMenu,
    spinner::Spinner,
    v_flex,
};
use gpui_kit::{
    AnyElement, Context, FontWeight, InteractiveElement, IntoElement, ParentElement,
    SharedString, StatefulInteractiveElement, Styled, Window, assets::IconName, div,
    prelude::FluentBuilder, retain_all,
};

impl App {
    pub fn playlist_view(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let open = self
            .open_playlist
            .as_ref()
            .and_then(|name| self.model.playlists.iter().find(|p| &p.name == name));
        v_flex()
            // Frees the decoded covers when another list shows.
            .image_cache(retain_all(SharedString::from(
                match (self.open_library, open) {
                    (Some(kind), _) => format!("covers-of-library-{}", title(kind)),
                    (None, Some(playlist)) => format!("covers-of-{}", playlist.name),
                    (None, None) => "covers-of-playlists".to_string(),
                },
            )))
            .size_full()
            .min_h_0()
            .px_2()
            .py_3()
            .gap_3()
            .bg(cx.theme().sidebar)
            .map(|el| match (self.open_library, open) {
                (Some(kind), _) => el.children(self.library_songs(kind, cx)),
                (None, Some(playlist)) => el.children(self.playlist_songs(playlist, cx)),
                (None, None) => el.children(self.playlist_list(cx)),
            })
            .children(self.sidebar_status(cx))
    }

    /// The running import, or what just happened.
    fn sidebar_status(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let muted = cx.theme().muted_foreground;
        let line = h_flex().flex_shrink_0().px_2().gap_2().text_sm();
        if let Some(import) = &self.model.import {
            let text = if import.total == 0 {
                "Reading the playlist…".to_string()
            } else {
                format!("Importing {} of {}…", import.done, import.total)
            };
            return Some(
                line.text_color(muted)
                    .child(Spinner::new().color(muted).small())
                    .child(text)
                    .into_any_element(),
            );
        }
        let notice = self.model.notice.clone()?;
        Some(
            line.child(div().flex_1().min_w_0().child(notice))
                .child(
                    Button::new("dismiss-notice")
                        .ghost()
                        .xsmall()
                        .icon(Icon::new(IconName::X))
                        .accessibility_label("Dismiss")
                        .on_click(cx.listener(|app, _, _, cx| {
                            app.model.notice = None;
                            cx.notify();
                        })),
                )
                .into_any_element(),
        )
    }

    /// The field for a new name or a playlist link, while it is wanted.
    fn name_row(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let label = match self.naming.as_ref()? {
            Naming::New => "Create playlist",
            Naming::Rename(_) => "Rename playlist",
            Naming::Link(_) => "Import playlist",
        };
        Some(
            h_flex()
                .px_2()
                .gap_2()
                .child(Input::new(&self.new_playlist).small().flex_1())
                .child(
                    Button::new("submit-name")
                        .small()
                        .icon(Icon::new(IconName::Check))
                        .tooltip(format!("{label} (Enter)"))
                        .accessibility_label(label)
                        .loading(self.model.creating.is_some())
                        .disabled(self.model.closed)
                        .on_click(
                            cx.listener(|app, _, window, cx| app.submit_name(window, cx)),
                        ),
                )
                .into_any_element(),
        )
    }

    fn playlist_list(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let muted = cx.theme().muted_foreground;
        let playlists = &self.model.playlists;
        let naming = self.naming == Some(Naming::New);
        let (icon, tip) = if naming {
            (IconName::X, "Cancel (Esc)")
        } else {
            (IconName::Plus, "New playlist")
        };
        let library = v_flex()
            .flex_shrink_0()
            .px_1()
            .children(LIBRARY.into_iter().map(|kind| {
                Button::new(title(kind))
                    .ghost()
                    .w_full()
                    .accessibility_label(format!("Open {}", title(kind)))
                    .child(
                        h_flex()
                            .w_full()
                            .gap_3()
                            .child(Icon::new(library_icon(kind)).small().text_color(muted))
                            .child(title(kind)),
                    )
                    .on_click(cx.listener(move |app, _, window, cx| {
                        app.show_library(kind, window, cx)
                    }))
            }))
            .into_any_element();
        let header = h_flex()
            .px_2()
            .gap_2()
            .child(
                div()
                    .flex_1()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child("Playlists"),
            )
            .child(
                Button::new("new-playlist")
                    .ghost()
                    .small()
                    .icon(Icon::new(icon))
                    .tooltip(tip)
                    .accessibility_label(tip)
                    .disabled(self.model.closed)
                    .on_click(cx.listener(move |app, _, window, cx| {
                        app.name_playlist((!naming).then_some(Naming::New), window, cx)
                    })),
            )
            .into_any_element();
        let name_row = self.name_row(cx);
        let list = v_flex()
                .id("playlists")
                .flex_1()
                .min_h_0()
                .overflow_y_scroll()
                .p_1() // room for the focus ring
                .gap_1()
                .when(playlists.is_empty(), |el| {
                    el.child(
                        div().px_1().text_color(muted).child(
                            "No playlists yet. Press + to make one for your favourite songs.",
                        ),
                    )
                })
                .children(playlists.iter().enumerate().map(|(index, playlist)| {
                    let name = playlist.name.clone();
                    Button::new(("playlist", index))
                        .ghost()
                        .w_full()
                        .h_12()
                        .px_1()
                        .flex_shrink_0()
                        .accessibility_label(format!("Open playlist {name}"))
                        .child(
                            h_flex()
                                .w_full()
                                .min_w_0()
                                .gap_3()
                                .child(thumb(self.model.playlist_cover(playlist), cx))
                                .child(
                                    v_flex()
                                        .flex_1()
                                        .min_w_0()
                                        .items_start()
                                        .child(div().w_full().truncate().child(name.clone()))
                                        .child(
                                            div()
                                                .text_sm()
                                                .text_color(muted)
                                                .child(song_count(playlist.songs.len())),
                                        ),
                                ),
                        )
                        .on_click(cx.listener(move |app, _, window, cx| {
                            // The name field goes away with the list; keep Space working.
                            app.naming = None;
                            app.focus.focus(window, cx);
                            app.open_playlist = Some(name.clone());
                            app.send(Command::PlaylistCovers { name: name.clone() }, cx);
                        }))
                }))
                .into_any_element();
        [Some(library), Some(header), name_row, Some(list)]
            .into_iter()
            .flatten()
            .collect()
    }

    fn playlist_songs(&self, playlist: &PlaylistView, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let muted = cx.theme().muted_foreground;
        let row_bg = cx.theme().secondary;
        let closed = self.model.closed;
        let removing = self.model.removing;
        let current = self.model.state.as_ref().and_then(|s| s.current.as_ref());
        let name = &playlist.name;
        let app = cx.entity().downgrade();
        let name_row = self.name_row(cx);
        let mut parts = vec![
            h_flex()
                .gap_2()
                .child(
                    Button::new("back")
                        .ghost()
                        .small()
                        .icon(Icon::new(IconName::ArrowLeft))
                        .tooltip("All playlists")
                        .accessibility_label("All playlists")
                        .on_click(cx.listener(|app, _, _, cx| {
                            app.open_playlist = None;
                            cx.notify();
                        })),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .font_weight(FontWeight::SEMIBOLD)
                        .child(name.clone()),
                )
                .child(
                    more_button("playlist-more", "Playlist options")
                        .disabled(closed)
                        .dropdown_menu({
                            let (app, name) = (app.clone(), name.clone());
                            let importing = self.model.import.is_some();
                            move |menu, _, _| {
                                let (rename, link, file, delete) =
                                    (name.clone(), name.clone(), name.clone(), name.clone());
                                menu.item(menu_item(&app, "Rename…", move |app, window, cx| {
                                    let naming = Naming::Rename(rename.clone());
                                    app.name_playlist(Some(naming), window, cx)
                                }))
                                .item(
                                    menu_item(&app, "Import from YouTube…", move |app, window, cx| {
                                        let naming = Naming::Link(link.clone());
                                        app.name_playlist(Some(naming), window, cx)
                                    })
                                    .disabled(importing),
                                )
                                .item(
                                    menu_item(&app, "Import from a text file…", move |app, _, cx| {
                                        app.import_file(file.clone(), cx)
                                    })
                                    .disabled(importing),
                                )
                                .separator()
                                .item(menu_item(
                                    &app,
                                    "Delete playlist…",
                                    move |_, window, cx| confirm_delete(delete.clone(), window, cx),
                                ))
                            }
                        }),
                )
                .into_any_element(),
            h_flex()
                .flex_wrap()
                .px_2()
                .gap_2()
                .child(
                    Button::new("play-playlist")
                        .small()
                        .icon(Icon::new(IconName::Play))
                        .label("Play")
                        .disabled(closed || playlist.songs.is_empty())
                        .on_click(cx.listener({
                            let name = name.clone();
                            move |app, _, _, cx| {
                                let (name, shuffle) = (name.clone(), false);
                                app.send(Command::PlaylistPlay { name, shuffle }, cx)
                            }
                        })),
                )
                .child(
                    Button::new("shuffle-playlist")
                        .small()
                        .icon(Icon::new(IconName::Shuffle))
                        .label("Shuffle")
                        .disabled(closed || playlist.songs.is_empty())
                        .on_click(cx.listener({
                            let name = name.clone();
                            move |app, _, _, cx| {
                                let (name, shuffle) = (name.clone(), true);
                                app.send(Command::PlaylistPlay { name, shuffle }, cx)
                            }
                        })),
                )
                .child(
                    Button::new("add-current")
                        .small()
                        .icon(Icon::new(IconName::Plus))
                        .label(if self.model.adding {
                            "Adding…"
                        } else {
                            "Add current song"
                        })
                        .loading(self.model.adding)
                        .disabled(closed || current.is_none())
                        .on_click(cx.listener({
                            let name = name.clone();
                            move |app, _, _, cx| {
                                let current =
                                    app.model.state.as_ref().and_then(|s| s.current.as_ref());
                                if let Some(current) = current {
                                    let command = Command::PlaylistAdd {
                                        name: name.clone(),
                                        song: current.title.clone(),
                                        link: current.link.clone(),
                                    };
                                    app.send(command, cx);
                                }
                            }
                        })),
                )
                .into_any_element(),
            v_flex()
                .id("playlist-songs")
                .flex_1()
                .min_h_0()
                .overflow_y_scroll()
                .p_1() // room for the focus ring
                .gap_1()
                .when(playlist.songs.is_empty(), |el| {
                    el.child(
                        v_flex()
                            .items_center()
                            .py_6()
                            .gap_4()
                            .text_center()
                            .child(record(cx).size_20())
                            .child("Nothing in here yet")
                            .child(
                                div()
                                    .text_sm()
                                    .text_color(muted)
                                    .child(
                                        "Search for a song and choose ⋯ to add it here.",
                                    ),
                            ),
                    )
                })
                .children(playlist.songs.iter().enumerate().map(|(index, song)| {
                    let (app, name) = (app.clone(), name.clone());
                    let last = playlist.songs.len() - 1;
                    let more = more_button(("song-more", index), "Song options")
                        .disabled(closed || removing)
                        .dropdown_menu(move |menu, _, _| {
                            let step = |label, to: usize| {
                                let name = name.clone();
                                menu_item(&app, label, move |app, _, cx| {
                                    let (name, from) = (name.clone(), index);
                                    app.send(Command::PlaylistMove { name, from, to }, cx)
                                })
                            };
                            let name = name.clone();
                            menu.item(step("Move up", index.saturating_sub(1)).disabled(index == 0))
                                .item(step("Move down", index + 1).disabled(index == last))
                                .separator()
                                .item(menu_item(&app, "Remove", move |app, _, cx| {
                                    let name = name.clone();
                                    app.send(Command::PlaylistRemoveSong { name, index }, cx)
                                }))
                        });
                    let cover = thumb(self.model.cover(song.link.as_deref()), cx);
                    song_row(cover, &song.name, None, more, row_bg)
                }))
                .into_any_element(),
        ];
        if let Some(row) = name_row {
            parts.insert(1, row);
        }
        parts
    }
}


fn confirm_delete(name: String, window: &mut Window, cx: &mut Context<App>) {
    let app = cx.entity();
    window.open_alert_dialog(cx, move |alert, _, _| {
        let (app, name) = (app.clone(), name.clone());
        alert
            .title("Delete playlist?")
            .description(format!("“{name}” will be deleted. This cannot be undone."))
            .button_props(
                DialogButtonProps::default()
                    .ok_text("Delete")
                    .ok_variant(ButtonVariant::Danger),
            )
            .confirm()
            .on_ok(move |_, _, cx| {
                let name = name.clone();
                app.update(cx, |app, cx| {
                    app.open_playlist = None;
                    app.send(Command::PlaylistDelete { name }, cx);
                });
                true
            })
    });
}
