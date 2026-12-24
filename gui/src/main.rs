#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use gpui_kit::component::{Theme, ThemeMode};
use gpui_kit::{
    AppContext, Bounds, TaskExt, TitlebarOptions, WindowBounds, WindowOptions, px, size,
};

mod app;
mod engine;
mod model;
mod player_bar;
#[allow(dead_code)] // playlist commands are sent by the playlists sidebar
mod protocol;
mod queue_view;

fn main() {
    gpui_kit::application()
        .with_assets(gpui_kit::assets::AllAssets)
        .with_quit_mode(gpui_kit::QuitMode::Explicit) // the app quits after the engine stops
        .run(|cx| {
            gpui_kit::init(cx);
            Theme::change(ThemeMode::Dark, None, cx);
            let titlebar = TitlebarOptions {
                title: Some("Soundbound".into()),
                ..Default::default()
            };
            let options = WindowOptions {
                titlebar: Some(titlebar),
                window_bounds: Some(WindowBounds::Windowed(Bounds::centered(
                    None,
                    size(px(900.), px(640.)),
                    cx,
                ))),
                window_min_size: Some(size(px(640.), px(420.))),
                ..Default::default()
            };
            let engine = engine::Engine::spawn(engine::engine_command());
            gpui_kit::open_window(options, cx, |window, cx| {
                cx.new(|cx| app::App::new(engine, window, cx))
            })
            .detach_and_log_err(cx);
        });
}
