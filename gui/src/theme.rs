//! Component setup and the app's colours: a dark theme with one leaf-green accent.

use gpui_kit::App;
use gpui_kit::component::{Theme, ThemeMode};

pub fn init(cx: &mut App) {
    gpui_kit::init(cx);
    Theme::change(ThemeMode::Dark, None, cx);
    let mut config = (*Theme::global(cx).dark_theme).clone();
    let colors = &mut config.colors;
    // About 10:1 on the window background, and 9:1 under the dark button text.
    let accent = Some("#7ccf6b".into());
    colors.primary = accent.clone();
    colors.primary_hover = Some("#93db84".into());
    colors.primary_active = Some("#66b856".into());
    colors.primary_foreground = Some("#0d1f0a".into());
    colors.progress_bar = accent.clone();
    colors.slider_bar = accent.clone();
    // Dark, so the search field, focused from the start, does not outshine the controls.
    colors.ring = Some("#4f8f43".into());
    colors.slider_thumb = Some("#fafafa".into());
    colors.caret = accent;
    colors.selection = Some("#7ccf6b4d".into());
    Theme::global_mut(cx).dark_theme = config.into();
    Theme::change(ThemeMode::Dark, None, cx);
}
