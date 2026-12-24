#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use gpui_kit::component::{Theme, ThemeMode};
use gpui_kit::{AppContext, Bounds, TitlebarOptions, WindowBounds, WindowOptions, px, size};

mod app;
mod engine;
mod model;
mod player_bar;
mod playlist_view;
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
                window_min_size: Some(size(px(640.), px(480.))),
                ..Default::default()
            };
            let engine = engine::Engine::spawn(engine::engine_command());
            let window = gpui_kit::open_window(options, cx, |window, cx| {
                cx.new(|cx| app::App::new(engine, window, cx))
            });
            // Without a window nothing else would end the process.
            cx.spawn(async move |cx| {
                if let Err(e) = window.await {
                    eprintln!("could not open the window: {e:#}");
                    cx.update(|cx| cx.quit());
                }
            })
            .detach();
        });
}
