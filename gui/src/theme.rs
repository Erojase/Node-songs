//! Component setup and the app's look: a dark forest, cream text and one leaf-green accent.

use gpui_kit::component::{Theme, ThemeMode};
use gpui_kit::{App, Global, Hsla, SharedString, rgb};

/// For the app name and the song title. Everything else uses the system font.
const DISPLAY_FAMILY: &str = "Bricolage Grotesque";
static DISPLAY_FONT: &[u8] = include_bytes!("../assets/fonts/BricolageGrotesque.ttf");

struct DisplayFont(SharedString);
impl Global for DisplayFont {}

/// The colours of drawn records and of the sleeve of a song without a cover.
pub struct RecordColors {
    pub vinyl: Hsla,
    pub groove: Hsla,
    pub sheen: Hsla,
    pub label: Hsla,
    pub print: Hsla,
    pub sleeve: Hsla,
    pub sleeve_art: Hsla,
}

pub fn record_colors(cx: &App) -> RecordColors {
    let theme = Theme::global(cx);
    RecordColors {
        vinyl: rgb(0x050806).into(),
        groove: rgb(0x33473b).into(),
        sheen: theme.foreground.opacity(0.09),
        label: theme.primary,
        print: theme.primary_foreground,
        sleeve: rgb(0x2c4a39).into(),
        sleeve_art: rgb(0x47705a).into(),
    }
}

pub fn display_font(cx: &App) -> SharedString {
    cx.global::<DisplayFont>().0.clone()
}

/// Windows can list the variable font under a name with its optical size, like "… 14pt".
fn display_name(installed: &[String]) -> Option<&String> {
    installed
        .iter()
        .filter(|name| name.starts_with(DISPLAY_FAMILY))
        .min()
}

pub fn init(cx: &mut App) {
    gpui_kit::init(cx);
    Theme::change(ThemeMode::Dark, None, cx);

    if let Err(e) = cx.text_system().add_fonts(vec![DISPLAY_FONT.into()]) {
        eprintln!("could not load the title font: {e:#}");
    }
    let installed = cx.text_system().all_font_names();
    let display = display_name(&installed)
        .map_or_else(|| Theme::global(cx).font_family.clone(), |n| n.into());
    cx.set_global(DisplayFont(display));

    let mut config = (*Theme::global(cx).dark_theme).clone();
    let colors = &mut config.colors;
    let [forest, panel, row] = ["#0f1a14", "#17251c", "#213328"].map(|c| Some(c.into()));
    // On the forest, the panel and a row: cream is over 11:1, sage 6:1, leaf 7:1 and danger 5:1.
    let [cream, sage, leaf] = ["#f2f0e6", "#9db3a4", "#7ccf6b"].map(|c| Some(c.into()));
    colors.background = forest;
    colors.foreground = cream.clone();
    colors.sidebar = panel.clone();
    colors.status_bar = panel;
    colors.border = Some("#2c4335".into());
    colors.input = Some("#5a7565".into());
    colors.muted = row.clone();
    colors.muted_foreground = sage;
    colors.popover = row.clone();
    colors.popover_foreground = cream.clone();
    colors.secondary = row;
    colors.secondary_foreground = cream.clone();
    colors.secondary_hover = Some("#2c4335".into());
    colors.secondary_active = Some("#37523f".into());
    // The hover of quiet buttons, which paint it at half strength.
    colors.accent = Some("#3d5a49".into());
    colors.accent_foreground = cream.clone();
    colors.primary = leaf.clone();
    colors.primary_hover = Some("#93db84".into());
    colors.primary_active = Some("#66b856".into());
    colors.primary_foreground = Some("#0d1f0a".into());
    colors.danger = Some("#f0897a".into());
    colors.danger_hover = Some("#f59e91".into());
    colors.danger_active = Some("#dc7465".into());
    colors.danger_foreground = Some("#2a0d08".into());
    colors.progress_bar = leaf.clone();
    colors.slider_bar = leaf.clone();
    colors.slider_thumb = cream;
    // Below the leaf, so the search field, focused from the start, does not outshine the controls.
    colors.ring = Some("#6bb85c".into());
    colors.caret = leaf;
    colors.selection = Some("#7ccf6b4d".into());
    Theme::global_mut(cx).dark_theme = config.into();
    Theme::change(ThemeMode::Dark, None, cx);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_title_font_under_either_name() {
        let names = |list: &[&str]| list.iter().map(|n| n.to_string()).collect::<Vec<_>>();
        for (installed, want) in [
            (
                vec!["Arial", "Bricolage Grotesque 96pt", "Bricolage Grotesque"],
                Some("Bricolage Grotesque"),
            ),
            (
                vec![
                    "Bricolage Grotesque 96pt ExtraBold",
                    "Bricolage Grotesque 14pt",
                ],
                Some("Bricolage Grotesque 14pt"),
            ),
            (vec!["Arial"], None),
        ] {
            let installed = names(&installed);
            assert_eq!(display_name(&installed).map(String::as_str), want);
        }
    }
}
