//! What the window shows, built from engine events. No UI types here.

use crate::protocol::{Command, Event, ItemState, Playback, PlaylistView, StateEvent};

#[derive(Default)]
pub struct Model {
    pub state: Option<StateEvent>,
    pub playlists: Vec<PlaylistView>,
    pub error: Option<String>,
    pub closed: bool,
    /// A song removal is in flight. Removal is by index, so a second click could hit the wrong song.
    pub removing: bool,
    /// A "Add current song" is in flight (it can take a search).
    pub adding: bool,
    /// The playlist being created, until the engine confirms or rejects it.
    pub creating: Option<String>,
    /// The name, as typed, of a playlist that was just created.
    pub created: Option<String>,
}

impl Model {
    pub fn sent(&mut self, command: &Command) {
        match command {
            Command::PlaylistAdd { .. } => self.adding = true,
            Command::PlaylistCreate { name } => self.creating = Some(name.clone()),
            Command::PlaylistRemoveSong { .. } => self.removing = true,
            _ => {}
        }
    }

    /// Returns true when the playlists must be requested again: a failed add may
    /// still have created the playlist. Only once, so a failing refresh cannot loop.
    pub fn apply(&mut self, e: Event) -> bool {
        match e {
            Event::State(state) => self.state = Some(state),
            Event::Playlists { playlists } => {
                // By novelty, not by name: the engine may store the accents of a name differently.
                let is_new = |p: &PlaylistView| !self.playlists.iter().any(|q| q.name == p.name);
                if playlists.iter().any(is_new) {
                    self.created = self.creating.take();
                }
                self.playlists = playlists;
                self.removing = false;
                self.adding = false;
            }
            Event::Error { message } => {
                eprintln!("engine error: {message}");
                self.error = Some(friendly_error(&message));
                self.removing = false;
                self.creating = None;
                return std::mem::take(&mut self.adding);
            }
            Event::Closed => self.closed = true,
        }
        false
    }

    /// Something is audible or paused, whatever is being searched for meanwhile.
    pub fn can_toggle(&self) -> bool {
        !self.closed
            && self
                .state
                .as_ref()
                .is_some_and(|s| s.playback != Playback::Idle)
    }

    /// The current song is being found and nothing is audible yet.
    pub fn loading(&self) -> bool {
        !self.closed
            && self.state.as_ref().is_some_and(|s| {
                s.playback == Playback::Idle
                    && s.current
                        .as_ref()
                        .is_some_and(|c| c.state == ItemState::Preparing)
            })
    }

    /// What an empty "Up next" says: first how to play, then how to queue.
    pub fn queue_hint(&self) -> &'static str {
        if self.state.as_ref().is_some_and(|s| s.current.is_some()) {
            "Nothing queued. Search for another song and choose “Add to queue”."
        } else {
            "Type a song or artist above and press Enter. The best match starts playing."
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
    // Engine messages already written for the user; anything else unmatched is technical.
    const PLAIN: [&str; 4] = [
        "Nothing queued after this song",
        "Playlist \"",
        "No playlist \"",
        "Already in \"",
    ];
    let couldnt = |verb: &str, song: Option<&str>| {
        let song = song.map_or("that song".to_string(), |name| {
            format!("\"{}\"", name.chars().take(60).collect::<String>())
        });
        format!(
            "Couldn't {verb} {song}. It may be unavailable, or your internet connection may be down."
        )
    };
    let ytdlp = [": yt-dlp failed:", ": yt-dlp produced no file"]
        .iter()
        .find_map(|marker| message.split_once(marker));

    let text = if message.starts_with("queue stopped after") {
        "Several songs in a row couldn't play. They may be unavailable, or your internet connection may be down. Press Next to retry."
            .to_string()
    } else if let Some(name) = named("Could not finish \"") {
        let name: String = name.chars().take(60).collect();
        format!(
            "\"{name}\" stopped early: the rest couldn't be downloaded. Check your internet connection and try again."
        )
    } else if let Some(name) = named("No source could play \"") {
        couldnt("play", Some(name))
    } else if let Some(name) = named("Could not download \"") {
        couldnt("download", Some(name))
    } else if let Some((label, _)) = ytdlp {
        couldnt("play", Some(label).filter(|l| *l != "radio"))
    } else if message.starts_with("yt-dlp ") {
        couldnt("play", None)
    } else if message == "Invalid playlist name" {
        "Playlist names can only use letters, numbers, spaces, - and _ (up to 64).".to_string()
    } else if let Some(name) = message
        .strip_prefix("Playlist \"")
        .and_then(|rest| rest.strip_suffix("\" is corrupt"))
    {
        format!("Playlist \"{name}\" is damaged. Delete it and create it again.")
    } else if PLAIN.iter().any(|start| message.starts_with(start)) {
        message.lines().next().unwrap_or_default().to_string()
    } else {
        "Something went wrong. Please try again.".to_string()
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
        assert_eq!(
            m.error.as_deref(),
            Some("Something went wrong. Please try again.")
        );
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
    fn tracks_pending_work_and_hints() {
        let mut m = Model::default();
        assert!(m.queue_hint().contains("press Enter"));
        let state = r#"{"event":"state","playback":"idle","current":{"label":"x","state":"preparing","title":"x","artist":null,"link":null},"position":0,"duration":null,"volume":40,"upcoming":[]}"#;
        m.apply(serde_json::from_str(state).unwrap());
        assert!(m.loading());
        assert!(m.queue_hint().contains("Add to queue"));

        m.sent(&Command::PlaylistCreate { name: "p".into() });
        assert_eq!(m.created, None);
        let playlists = r#"{"event":"playlists","playlists":[{"name":"p","songs":[]}]}"#;
        m.apply(serde_json::from_str(playlists).unwrap());
        assert_eq!(m.created.take().as_deref(), Some("p"));
        // The typed name may differ from the stored one in how accents are encoded.
        m.sent(&Command::PlaylistCreate {
            name: "e\u{301}".into(),
        });
        m.apply(serde_json::from_str(playlists).unwrap());
        assert_eq!(m.created, None);
        let both = r#"{"event":"playlists","playlists":[{"name":"p","songs":[]},{"name":"\u00e9","songs":[]}]}"#;
        m.apply(serde_json::from_str(both).unwrap());
        assert_eq!(m.created.take().as_deref(), Some("e\u{301}"));
        assert_eq!(m.creating, None);

        m.sent(&Command::PlaylistCreate { name: "p".into() });
        m.apply(Event::Error {
            message: "Playlist \"p\" already exists".into(),
        });
        assert_eq!(m.creating, None);

        m.sent(&Command::PlaylistAdd {
            name: "p".into(),
            song: "x".into(),
            link: None,
        });
        assert!(m.adding);
        m.apply(serde_json::from_str(playlists).unwrap());
        assert!(!m.adding);
        m.apply(Event::Closed);
        assert!(!m.loading());
    }

    #[test]
    fn errors_are_short_and_plain() {
        let raw = r#"x: No source could play "x" (youtube: ERROR "a" (403); soundcloud: none)"#;
        assert_eq!(
            friendly_error(raw),
            r#"Couldn't play "x". It may be unavailable, or your internet connection may be down."#
        );
        assert_eq!(
            friendly_error(r#"radio: No source could play "a "b" c""#),
            r#"Couldn't play "a "b" c". It may be unavailable, or your internet connection may be down."#
        );
        assert_eq!(
            friendly_error(r#"x: Could not download "Song" (youtube)"#),
            r#"Couldn't download "Song". It may be unavailable, or your internet connection may be down."#
        );
        assert_eq!(
            friendly_error(r#"queue stopped after 3 failures (n resumes). x: boom"#),
            "Several songs in a row couldn't play. They may be unavailable, or your internet connection may be down. Press Next to retry."
        );
        assert_eq!(
            friendly_error("Nothing queued after this song"),
            "Nothing queued after this song"
        );
        for (raw, name) in [
            (
                "Song: yt-dlp failed: ERROR: [youtube] abc: Video unavailable",
                "Song",
            ),
            ("Song: yt-dlp produced no file for abc", "Song"),
            ("yt-dlp failed: ERROR: [youtube] abc: Sign in", ""),
            ("radio: yt-dlp failed: spawn ENOENT", ""),
        ] {
            let song = if name.is_empty() {
                "that song".to_string()
            } else {
                format!("\"{name}\"")
            };
            assert_eq!(
                friendly_error(raw),
                format!(
                    "Couldn't play {song}. It may be unavailable, or your internet connection may be down."
                )
            );
        }
        let song = "x".repeat(80);
        for reason in [
            "boom",
            "yt-dlp failed: ERROR",
            r#"Could not download "y" (youtube)"#,
        ] {
            assert_eq!(
                friendly_error(&format!(r#"Could not finish "{song}" ({reason})"#)),
                format!(
                    r#""{}" stopped early: the rest couldn't be downloaded. Check your internet connection and try again."#,
                    &song[..60]
                )
            );
        }
        for raw in [
            "Song: ENOSPC: no space left on device, write",
            "Unknown command: x",
            " \n",
        ] {
            assert_eq!(
                friendly_error(raw),
                "Something went wrong. Please try again."
            );
        }
        let long = format!("Already in \"{}\"", "é".repeat(500));
        assert_eq!(friendly_error(&long).chars().count(), 160);
    }

    #[test]
    fn pause_works_whenever_something_sounds() {
        let mut m = Model::default();
        assert!(!m.can_toggle());
        for (playback, want) in [("playing", true), ("paused", true), ("idle", false)] {
            let state = format!(
                r#"{{"event":"state","playback":"{playback}","current":null,"position":0,"duration":null,"volume":40,"upcoming":[]}}"#
            );
            m.apply(serde_json::from_str(&state).unwrap());
            assert_eq!(m.can_toggle(), want, "{playback}");
        }
        m.state.as_mut().unwrap().playback = Playback::Playing;
        m.apply(Event::Closed);
        assert!(!m.can_toggle());
    }

    fn playlists(json: &str) -> Event {
        serde_json::from_str(&format!(r#"{{"event":"playlists","playlists":{json}}}"#)).unwrap()
    }

    fn failed() -> Event {
        Event::Error {
            message: "boom".into(),
        }
    }

    #[test]
    fn second_playlists_event_replaces_the_first() {
        let mut m = Model::default();
        m.apply(playlists(
            r#"[{"name":"a","songs":[]},{"name":"b","songs":[]}]"#,
        ));
        m.apply(playlists(r#"[{"name":"c","songs":[]}]"#));
        assert_eq!(m.playlists.len(), 1);
        assert_eq!(m.playlists[0].name, "c");
    }

    #[test]
    fn failed_add_asks_for_the_playlists_once() {
        let mut m = Model::default();
        assert!(!m.apply(failed()));
        m.sent(&Command::PlaylistAdd {
            name: "a".into(),
            song: "s".into(),
            link: None,
        });
        assert!(m.apply(failed()));
        // A damaged playlist makes the refresh itself fail: it must not loop.
        assert!(!m.apply(failed()));
    }

    #[test]
    fn one_song_removal_at_a_time() {
        let remove = Command::PlaylistRemoveSong {
            name: "a".into(),
            index: 0,
        };
        let mut m = Model::default();
        m.sent(&remove);
        assert!(m.removing);
        m.apply(playlists("[]"));
        assert!(!m.removing);
        m.sent(&remove);
        m.apply(failed());
        assert!(!m.removing);
    }

    #[test]
    fn playlist_errors_read_well() {
        for plain in [
            r#"Playlist "a" already exists"#,
            r#"Playlist "a" is empty"#,
            r#"Playlist "con" can't be created: Windows reserves that name"#,
            r#"No playlist "a""#,
            r#"Already in "a""#,
        ] {
            assert_eq!(friendly_error(plain), plain);
        }
        assert_eq!(
            friendly_error("Invalid playlist name"),
            "Playlist names can only use letters, numbers, spaces, - and _ (up to 64)."
        );
        assert_eq!(
            friendly_error(r#"Playlist "a" is corrupt"#),
            r#"Playlist "a" is damaged. Delete it and create it again."#
        );
    }

    #[test]
    fn blank_search_sends_nothing() {
        assert_eq!(query("  \t"), None);
        assert_eq!(query(" abba ").as_deref(), Some("abba"));
    }
}
