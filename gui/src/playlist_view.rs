//! The playlists sidebar: the list of playlists, or the songs of the open one.

use crate::app::App;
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
    v_flex,
};
use gpui_kit::{
    AnyElement, Context, Div, FontWeight, InteractiveElement, IntoElement, ParentElement,
    SharedString, StatefulInteractiveElement, Styled, Window, assets::IconName, div,
    prelude::FluentBuilder, px, retain_all,
};

impl App {
    pub fn playlist_view(&self, window: &Window, cx: &mut Context<Self>) -> impl IntoElement {
        let open = self
            .open_playlist
            .as_ref()
            .and_then(|name| self.model.playlists.iter().find(|p| &p.name == name));
        v_flex()
            // Frees the decoded covers when another list shows.
            .image_cache(retain_all(SharedString::from(match open {
                Some(playlist) => format!("covers-of-{}", playlist.name),
                None => "covers-of-playlists".to_string(),
            })))
            .map(|el| sidebar_width(el, window))
            .flex_shrink_0()
            .min_h_0()
            .px_2()
            .py_3()
            .gap_3()
            .border_r_1()
            .border_color(cx.theme().border)
            .bg(cx.theme().sidebar)
            .map(|el| match open {
                Some(playlist) => el.children(self.playlist_songs(playlist, cx)),
                None => el.children(self.playlist_list(cx)),
            })
    }

    fn playlist_list(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let muted = cx.theme().muted_foreground;
        let playlists = &self.model.playlists;
        vec![
            div()
                .px_2()
                .font_weight(FontWeight::SEMIBOLD)
                .child("Playlists")
                .into_any_element(),
            h_flex()
                .px_2()
                .gap_2()
                .child(Input::new(&self.new_playlist).small().flex_1())
                .child(
                    Button::new("create-playlist")
                        .small()
                        .icon(Icon::new(IconName::Plus))
                        .tooltip("Create playlist")
                        .accessibility_label("Create playlist")
                        .loading(self.model.creating.is_some())
                        .disabled(self.model.closed)
                        .on_click(cx.listener(|app, _, _, cx| app.create_playlist(cx))),
                )
                .into_any_element(),
            v_flex()
                .id("playlists")
                .flex_1()
                .min_h_0()
                .overflow_y_scroll()
                .p_1() // room for the focus ring
                .gap_1()
                .when(playlists.is_empty(), |el| {
                    el.child(
                        div().px_1().text_color(muted).child(
                            "No playlists yet. Name one above to keep your favourite songs.",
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
                            app.focus.focus(window, cx);
                            app.open_playlist = Some(name.clone());
                            app.send(Command::PlaylistCovers { name: name.clone() }, cx);
                        }))
                }))
                .into_any_element(),
        ]
    }

    fn playlist_songs(&self, playlist: &PlaylistView, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let muted = cx.theme().muted_foreground;
        let row_bg = cx.theme().secondary;
        let closed = self.model.closed;
        let removing = self.model.removing;
        let current = self.model.state.as_ref().and_then(|s| s.current.as_ref());
        let name = &playlist.name;
        vec![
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
                    Button::new("delete-playlist")
                        .ghost()
                        .small()
                        .icon(Icon::new(IconName::Trash).text_color(muted))
                        .tooltip("Delete playlist")
                        .accessibility_label("Delete playlist")
                        .disabled(closed)
                        .on_click(cx.listener({
                            let name = name.clone();
                            move |_, _, window, cx| confirm_delete(name.clone(), window, cx)
                        })),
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
                                app.send(Command::PlaylistPlay { name: name.clone() }, cx)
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
                                    .child("Play a song, then choose “Add current song”."),
                            ),
                    )
                })
                .children(playlist.songs.iter().enumerate().map(|(index, song)| {
                    let name = name.clone();
                    let remove = Button::new(("remove-song", index))
                        .tooltip("Remove from playlist")
                        .accessibility_label("Remove from playlist")
                        .disabled(closed || removing)
                        .on_click(cx.listener(move |app, _, _, cx| {
                            let name = name.clone();
                            app.send(Command::PlaylistRemoveSong { name, index }, cx)
                        }));
                    let cover = thumb(self.model.cover(song.link.as_deref()), cx);
                    song_row(cover, &song.name, None, remove, row_bg)
                }))
                .into_any_element(),
        ]
    }
}

/// The brand above it has the same width, so the search field starts where the songs do.
pub fn sidebar_width(el: Div, window: &Window) -> Div {
    if window.viewport_size().width < px(800.) {
        el.w_48()
    } else {
        el.w_64()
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
