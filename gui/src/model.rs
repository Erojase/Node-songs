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
            Event::Error { message } => self.error = Some(message),
            Event::Closed => self.closed = true,
        }
    }
}

pub fn format_time(seconds: f64) -> String {
    let s = seconds as u64; // saturates: negative and NaN become 0
    format!("{}:{:02}", s / 60, s % 60)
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
    fn blank_search_sends_nothing() {
        assert_eq!(query("  \t"), None);
        assert_eq!(query(" abba ").as_deref(), Some("abba"));
    }
}
