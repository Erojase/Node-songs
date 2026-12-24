#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use gpui_kit::{
    AppContext, Context, IntoElement, Render, TaskExt, TitlebarOptions, Window, WindowOptions, div,
};

// Not used by the empty window yet.
#[allow(dead_code)]
mod engine;
#[allow(dead_code)]
mod protocol;

struct Shell;

impl Render for Shell {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
    }
}

fn main() {
    gpui_kit::application()
        .with_assets(gpui_kit::assets::Assets)
        .run(|cx| {
            gpui_kit::init(cx);
            cx.on_window_closed(|cx, _| {
                if cx.windows().is_empty() {
                    cx.quit();
                }
            })
            .detach();
            let titlebar = TitlebarOptions {
                title: Some("Soundbound".into()),
                ..Default::default()
            };
            let options = WindowOptions {
                titlebar: Some(titlebar),
                ..Default::default()
            };
            gpui_kit::open_window(options, cx, |_, cx| cx.new(|_| Shell)).detach_and_log_err(cx);
        });
}
