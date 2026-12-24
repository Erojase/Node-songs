//! What the window shows, built from engine events. No UI types here.

use crate::protocol::{Event, PlaylistView, StateEvent};

#[derive(Default)]
pub struct Model {
    pub state: Option<StateEvent>,
    #[allow(dead_code)] // read by the playlists sidebar
    pub playlists: Vec<PlaylistView>,
    pub error: Option<String>,
    pub closed: bool,
}

impl Model {
    pub fn apply(&mut self, e: Event) {
        match e {
            Event::State(state) => self.state = Some(state),
            Event::Playlists { playlists } => self.playlists = playlists,
            Event::Error { message } => {
                eprintln!("engine error: {message}");
                self.error = Some(friendly_error(&message));
            }
            Event::Closed => self.closed = true,
        }
    }
}

pub fn format_time(seconds: f64) -> String {
    let s = seconds as u64; // saturates: negative and NaN become 0
    format!("{}:{:02}", s / 60, s % 60)
}

/// A short sentence for the banner, in place of the engine's technical message.
pub fn friendly_error(message: &str) -> String {
    const MAX: usize = 160;
    // The song name in `<marker>"name"`, optionally followed by ` (details)`.
    let named = |marker: &str| {
        let rest = message.split_once(marker)?.1;
        Some(match rest.split_once("\" (") {
            Some((name, _)) => name,
            None => rest.strip_suffix('"').unwrap_or(rest),
        })
    };
    let song = |name: &str| name.chars().take(80).collect::<String>();
    let text = if message.starts_with("queue stopped after") {
        "Several songs in a row couldn't play. Check your internet connection, then press Next."
            .to_string()
    } else if let Some(name) = named("No source could play \"") {
        format!(
            "Couldn't play \"{}\". Check your internet connection.",
            song(name)
        )
    } else if let Some(name) = named("Could not download \"") {
        format!(
            "Couldn't download \"{}\". Check your internet connection.",
            song(name)
        )
    } else {
        match message.trim().lines().next() {
            Some(line) => line.to_string(),
            None => "Something went wrong.".to_string(),
        }
    };
    if text.chars().count() > MAX {
        text.chars().take(MAX - 1).chain(['…']).collect()
    } else {
        text
    }
}

/// The search text to send, or `None` when there is nothing to search for.
pub fn query(text: &str) -> Option<String> {
    Some(text.trim().to_string()).filter(|q| !q.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_time() {
        assert_eq!(format_time(0.0), "0:00");
        assert_eq!(format_time(75.4), "1:15");
        assert_eq!(format_time(3600.0), "60:00");
    }

    #[test]
    fn applies_events() {
        let mut m = Model::default();
        m.apply(Event::Error {
            message: "no".into(),
        });
        assert_eq!(m.error.as_deref(), Some("no"));
        let state = r#"{"event":"state","playback":"idle","current":null,"position":0,"duration":null,"volume":40,"upcoming":[]}"#;
        m.apply(serde_json::from_str(state).unwrap());
        assert_eq!(m.state.as_ref().unwrap().volume, 40.0);
        let playlists = r#"{"event":"playlists","playlists":[{"name":"p","songs":[]}]}"#;
        m.apply(serde_json::from_str(playlists).unwrap());
        assert_eq!(m.playlists[0].name, "p");
        assert!(!m.closed);
        m.apply(Event::Closed);
        assert!(m.closed);
    }

    #[test]
    fn errors_are_short_and_plain() {
        let raw = r#"x: No source could play "x" (youtube: ERROR "a" (403); soundcloud: none)"#;
        assert_eq!(
            friendly_error(raw),
            r#"Couldn't play "x". Check your internet connection."#
        );
        assert_eq!(
            friendly_error(r#"radio: No source could play "a "b" c""#),
            r#"Couldn't play "a "b" c". Check your internet connection."#
        );
        assert_eq!(
            friendly_error(r#"x: Could not download "Song" (youtube)"#),
            r#"Couldn't download "Song". Check your internet connection."#
        );
        assert_eq!(
            friendly_error(r#"queue stopped after 3 failures (n resumes). x: boom"#),
            "Several songs in a row couldn't play. Check your internet connection, then press Next."
        );
        assert_eq!(
            friendly_error("Nothing queued after this song"),
            "Nothing queued after this song"
        );
        assert_eq!(friendly_error("boom\nstack trace"), "boom");
        assert_eq!(friendly_error(&"é".repeat(500)).chars().count(), 160);
        assert_eq!(friendly_error(" \n"), "Something went wrong.");
    }

    #[test]
    fn blank_search_sends_nothing() {
        assert_eq!(query("  \t"), None);
        assert_eq!(query(" abba ").as_deref(), Some("abba"));
    }
}
