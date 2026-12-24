//! The "Up next" list.

use crate::app::App;
use crate::protocol::{Command, ItemState};
use gpui_kit::component::{
    ActiveTheme, Disableable, Icon, Sizable,
    button::{Button, ButtonVariants},
    h_flex, v_flex,
};
use gpui_kit::{
    Context, FontWeight, InteractiveElement, IntoElement, ParentElement,
    StatefulInteractiveElement, Styled, assets::IconName, div, prelude::FluentBuilder,
};

impl App {
    pub fn queue_view(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let muted = cx.theme().muted_foreground;
        let row_bg = cx.theme().secondary;
        let danger = cx.theme().danger;
        let closed = self.model.closed;
        let hint = self.model.queue_hint();
        let upcoming = self.model.state.as_ref().map_or(&[][..], |s| &s.upcoming);

        v_flex()
            .id("queue")
            .flex_1()
            .min_h_0()
            .overflow_y_scroll()
            .px_4()
            .py_2()
            .gap_1()
            .child(div().font_weight(FontWeight::SEMIBOLD).child("Up next"))
            .when(upcoming.is_empty(), |el| {
                el.child(div().py_4().text_color(muted).child(hint))
            })
            .children(upcoming.iter().enumerate().map(|(index, item)| {
                // Waiting and ready are the normal course: only say what the user may notice.
                let status = match item.state {
                    ItemState::Queued | ItemState::Ready => None,
                    ItemState::Preparing => Some(("Loading…", muted)),
                    ItemState::Failed => Some(("Couldn’t load", danger)),
                };
                h_flex()
                    .flex_shrink_0()
                    .gap_3()
                    .px_3()
                    .py_2()
                    .rounded_md()
                    .bg(row_bg)
                    .child(Icon::new(IconName::Music).text_color(muted))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .child(item.label.clone()),
                    )
                    .children(
                        status.map(|(text, color)| div().text_sm().text_color(color).child(text)),
                    )
                    .child(
                        Button::new(("remove", index))
                            .ghost()
                            .small()
                            .icon(Icon::new(IconName::X))
                            .tooltip("Remove from queue")
                            .accessibility_label("Remove from queue")
                            .disabled(closed)
                            .on_click(cx.listener(move |app, _, _, cx| {
                                app.send(Command::Remove { index }, cx)
                            })),
                    )
            }))
    }
}
