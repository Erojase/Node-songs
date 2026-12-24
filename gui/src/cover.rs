//! Covers: a song's thumbnail as a record sleeve, with a drawn one for songs without it.

use crate::theme::record_colors;
use gpui_kit::{
    App, Div, Img, IntoElement, ObjectFit, ParentElement, Pixels, Size, Styled, StyledImage, div,
    img, prelude::FluentBuilder, px, svg,
};
use std::path::Path;
use std::sync::Arc;

/// The record, and how far it shows beside the sleeve, in sleeve sizes.
const DISC: f32 = 0.94;
const OUT: f32 = 0.42;
const PEEK: f32 = 0.14;

/// The sleeve shrinks with the window, so the title and the queue keep their room.
pub fn sleeve_size(window: Size<Pixels>) -> Pixels {
    let by_width = (window.width - px(360.)) * 0.4;
    by_width
        .min(window.height * 0.325)
        .clamp(px(112.), px(288.))
}

/// A square cover. The drawn sleeve stays under the image, for when it cannot load.
fn cover(path: Option<&Arc<Path>>, cx: &App) -> Div {
    let colors = record_colors(cx);
    let layer =
        |data: &'static [u8], color| svg().data(data).absolute().size_full().text_color(color);
    div()
        .flex_shrink_0()
        .relative()
        .overflow_hidden()
        .rounded_sm()
        .bg(colors.sleeve)
        .child(layer(include_bytes!("art/arcs.svg"), colors.sleeve_art))
        .child(layer(include_bytes!("art/sun.svg"), colors.label))
        .when_some(path, |el, path| {
            let image: Img = img(path.clone()).object_fit(ObjectFit::Cover);
            el.child(image.absolute().size_full().rounded_sm())
        })
}

/// The small cover of a row.
pub fn thumb(path: Option<&Arc<Path>>, cx: &App) -> Div {
    cover(path, cx).size_9()
}

/// Drawn in layers, because an SVG has one colour. Turning it needs the same rotation on each.
pub fn record(cx: &App) -> Div {
    let colors = record_colors(cx);
    let layer =
        |data: &'static [u8], color| svg().data(data).absolute().size_full().text_color(color);
    div()
        .flex_shrink_0()
        .relative()
        .child(layer(include_bytes!("art/disc.svg"), colors.vinyl))
        .child(layer(include_bytes!("art/grooves.svg"), colors.groove))
        .child(layer(include_bytes!("art/sheen.svg"), colors.sheen))
        .child(layer(include_bytes!("art/label.svg"), colors.label))
        .child(layer(include_bytes!("art/print.svg"), colors.print))
}

/// How wide the sleeve is with its record out: what is beside it stays put when that slides.
pub fn open_width(size: Pixels) -> Pixels {
    size * (1. + OUT)
}

/// The sleeve size whose open width is `width`.
pub fn sleeve_in(width: Pixels) -> Pixels {
    width * (1. / (1. + OUT))
}

/// The large cover, with its record out of the sleeve or only peeking.
pub fn sleeve(path: Option<&Arc<Path>>, size: Pixels, out: bool, cx: &App) -> impl IntoElement {
    let shown = if out { OUT } else { PEEK };
    div()
        .flex_shrink_0()
        .relative()
        .w(size * (1. + shown))
        .h(size)
        .child(
            record(cx)
                .absolute()
                .size(size * DISC)
                .top(size * ((1. - DISC) / 2.))
                .right_0(),
        )
        .child(cover(path, cx).size(size).shadow_lg())
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui_kit::size;

    #[test]
    fn the_sleeve_leaves_room_for_the_title() {
        let at = |w: f32, h: f32| f32::from(sleeve_size(size(px(w), px(h))));
        assert_eq!(at(640., 480.), 112.);
        assert!((200. ..220.).contains(&at(900., 640.)));
        assert_eq!(at(3000., 2000.), 288.);
        // Wide but low: the queue below needs the height.
        assert!(at(1600., 480.) < 160.);
    }
}
