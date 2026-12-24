//! The "Up next" list.

use crate::app::App;
use crate::cover::thumb;
use crate::model::clean_title;
use crate::protocol::{Command, ItemState};
use gpui_kit::component::{
    ActiveTheme, Disableable, Icon, Sizable,
    button::{Button, ButtonVariants},
    h_flex, v_flex,
};
use gpui_kit::{
    Context, Div, FontWeight, Hsla, InteractiveElement, IntoElement, ParentElement,
    StatefulInteractiveElement, Styled, assets::IconName, div, prelude::FluentBuilder,
};

impl App {
    pub fn queue_view(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let muted = cx.theme().muted_foreground;
        let row_bg = cx.theme().secondary;
        let danger = cx.theme().danger;
        let closed = self.model.closed;
        let upcoming = self.model.state.as_ref().map_or(&[][..], |s| &s.upcoming);

        v_flex()
            .id("queue")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .px_2()
            .pb_4()
            .gap_1()
            .child(
                div()
                    .pb_1()
                    .font_weight(FontWeight::SEMIBOLD)
                    .child("Up next"),
            )
            .when(upcoming.is_empty(), |el| {
                el.child(
                    div()
                        .text_color(muted)
                        .child("Nothing queued. Search for another song and choose + to add it."),
                )
            })
            .children(upcoming.iter().enumerate().map(|(index, item)| {
                // Waiting and ready are the normal course: only say what the user may notice.
                let status = match item.state {
                    ItemState::Queued | ItemState::Ready => None,
                    ItemState::Preparing => Some(("Loading…", muted)),
                    ItemState::Failed => Some(("Couldn’t load", danger)),
                };
                let remove = Button::new(("remove", index))
                    .tooltip("Remove from queue")
                    .accessibility_label("Remove from queue")
                    .disabled(closed)
                    .on_click(
                        cx.listener(move |app, _, _, cx| app.send(Command::Remove { index }, cx)),
                    );
                let cover = thumb(self.model.cover(item.link.as_deref()), cx);
                let remove = remove.ghost().small().icon(Icon::new(IconName::X));
                song_row(cover, &item.label, status, remove, row_bg)
            }))
    }
}

/// A song in the queue or in a playlist, with its remove button.
pub fn song_row(
    cover: Div,
    title: &str,
    status: Option<(&'static str, Hsla)>,
    action: impl IntoElement,
    background: Hsla,
) -> impl IntoElement {
    h_flex()
        .flex_shrink_0()
        .gap_3()
        .p_1()
        .rounded_md()
        .bg(background)
        .child(cover)
        .child(
            div()
                .flex_1()
                .min_w_0()
                .truncate()
                .child(clean_title(title)),
        )
        .children(status.map(|(text, color)| div().text_sm().text_color(color).child(text)))
        .child(action)
}
