//! JSON-lines protocol of the TypeScript engine (`engine-core.ts`).

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "cmd", rename_all = "lowercase")]
pub enum Command {
    Search {
        query: String,
    },
    Play {
        query: String,
        link: String,
    },
    Enqueue {
        query: String,
        link: String,
    },
    /// Opening again is how to retry.
    Lyrics {
        open: bool,
    },
    Toggle,
    Next,
    Settings,
    #[serde(rename = "settings.set")]
    SettingsSet {
        key: &'static str,
        value: serde_json::Value,
    },
    Seek {
        seconds: f64,
    },
    Volume {
        value: f64,
    },
    Remove {
        index: usize,
    },
    Playlists,
    #[serde(rename = "playlist.create")]
    PlaylistCreate {
        name: String,
    },
    #[serde(rename = "playlist.delete")]
    PlaylistDelete {
        name: String,
    },
    #[serde(rename = "playlist.play")]
    PlaylistPlay {
        name: String,
        shuffle: bool,
    },
    #[serde(rename = "playlist.rename")]
    PlaylistRename {
        name: String,
        to: String,
    },
    #[serde(rename = "playlist.move")]
    PlaylistMove {
        name: String,
        from: usize,
        to: usize,
    },
    /// `from` is a YouTube playlist link or the path of a text file.
    #[serde(rename = "playlist.import")]
    PlaylistImport {
        name: String,
        from: String,
    },
    /// Cycles off, all, one.
    Repeat,
    Shuffle,
    Library {
        kind: LibraryKind,
    },
    /// Without an `id` the whole list plays.
    #[serde(rename = "library.play")]
    LibraryPlay {
        kind: LibraryKind,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        shuffle: bool,
    },
    /// Asks for the covers of all its songs.
    #[serde(rename = "playlist.covers")]
    PlaylistCovers {
        name: String,
    },
    #[serde(rename = "playlist.add")]
    PlaylistAdd {
        name: String,
        song: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        link: Option<String>,
    },
    #[serde(rename = "playlist.removeSong")]
    PlaylistRemoveSong {
        name: String,
        index: usize,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "event", rename_all = "lowercase")]
pub enum Event {
    State(StateEvent),
    Playlists {
        playlists: Vec<PlaylistView>,
    },
    /// A local image for every song with that link.
    Cover {
        link: String,
        path: PathBuf,
    },
    Lyrics(Lyrics),
    Settings(SettingsView),
    Library(LibraryView),
    Import(ImportView),
    Results {
        query: String,
        results: Vec<SearchResult>,
    },
    Error {
        message: String,
        /// The search that failed, when it is about one.
        query: Option<String>,
    },
    /// Not sent by the engine: the client adds it when the engine's stdout ends.
    #[serde(skip)]
    Closed,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    pub cache_size_mb: f64,
    pub cache_age_days: f64,
    pub stream_ttl_hours: f64,
    pub progressive: bool,
    pub radio: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StateEvent {
    pub playback: Playback,
    pub current: Option<Current>,
    pub position: f64,
    pub duration: Option<f64>,
    pub volume: f64,
    pub upcoming: Vec<ItemView>,
    #[serde(default)]
    pub repeat: Repeat,
    #[serde(default)]
    pub shuffle: bool,
    /// There is something for Next to go to.
    #[serde(default, rename = "canNext")]
    pub can_next: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Repeat {
    #[default]
    Off,
    All,
    One,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LibraryKind {
    History,
    Most,
    Offline,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LibraryView {
    pub kind: LibraryKind,
    pub songs: Vec<LibrarySong>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LibrarySong {
    pub id: String,
    pub name: String,
    pub artist: Option<String>,
    pub link: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ImportView {
    pub name: String,
    pub done: u32,
    pub total: u32,
    pub added: u32,
    pub skipped: u32,
    pub failed: u32,
    pub finished: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Playback {
    Idle,
    Paused,
    Playing,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ItemState {
    Queued,
    Preparing,
    Ready,
    Failed,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ItemView {
    pub label: String,
    pub state: ItemState,
    pub link: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Current {
    #[allow(dead_code)] // sent by the engine, not shown
    pub label: String,
    pub state: ItemState,
    pub title: String,
    pub artist: Option<String>,
    pub link: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PlaylistView {
    pub name: String,
    pub songs: Vec<SongView>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SongView {
    pub name: String,
    pub link: Option<String>,
}

/// The lyrics of the current song, sent while they are open.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum Lyrics {
    /// For the song itself to be found, or for one to play.
    Waiting,
    Loading,
    Missing,
    Failed {
        message: String,
    },
    /// Without lines the song is instrumental.
    Ready {
        title: String,
        artist: String,
        lines: Vec<LyricLine>,
    },
}

#[derive(Debug, Clone, Deserialize)]
pub struct LyricLine {
    /// In seconds; unknown in unsynced lyrics.
    pub time: Option<f64>,
    pub text: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub title: String,
    pub artist: Option<String>,
    pub duration_sec: Option<f64>,
    pub link: String,
    /// Set here, not by the engine: the user queued it from this list.
    #[serde(skip)]
    pub queued: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn json(c: &Command) -> String {
        serde_json::to_string(c).unwrap()
    }

    #[test]
    fn play_serializes() {
        assert_eq!(
            json(&Command::Play {
                query: "x".into(),
                link: "l".into()
            }),
            r#"{"cmd":"play","query":"x","link":"l"}"#
        );
        assert_eq!(
            json(&Command::Search { query: "x".into() }),
            r#"{"cmd":"search","query":"x"}"#
        );
    }

    #[test]
    fn playlist_commands_use_dotted_names() {
        let c = Command::PlaylistRemoveSong {
            name: "a".into(),
            index: 0,
        };
        assert!(json(&c).contains(r#""cmd":"playlist.removeSong""#));
    }

    #[test]
    fn idle_state_deserializes() {
        let line = r#"{"event":"state","playback":"idle","current":null,"position":0,"duration":null,"volume":50,"upcoming":[]}"#;
        let e: Event = serde_json::from_str(line).unwrap();
        assert!(matches!(
            e,
            Event::State(StateEvent {
                current: None,
                duration: None,
                playback: Playback::Idle,
                ..
            })
        ));
    }

    #[test]
    fn covers_round_trip() {
        assert_eq!(
            json(&Command::PlaylistCovers { name: "p".into() }),
            r#"{"cmd":"playlist.covers","name":"p"}"#
        );
        let line = r#"{"event":"cover","link":"l","path":"C:\\covers\\a.jpg"}"#;
        let e: Event = serde_json::from_str(line).unwrap();
        assert!(
            matches!(e, Event::Cover { link, path } if link == "l" && path.to_str() == Some(r"C:\covers\a.jpg"))
        );
    }

    #[test]
    fn results_and_errors_deserialize() {
        let line = r#"{"event":"results","query":"q","results":[{"title":"t","artist":null,"durationSec":61.5,"link":"l"},{"title":"u","artist":"a","durationSec":null,"link":"m"}]}"#;
        let Event::Results { query, results } = serde_json::from_str(line).unwrap() else {
            panic!("not results");
        };
        assert_eq!((query.as_str(), results.len()), ("q", 2));
        assert_eq!(results[0].duration_sec, Some(61.5));
        assert_eq!(results[1].artist.as_deref(), Some("a"));
        let e: Event = serde_json::from_str(r#"{"event":"error","message":"m"}"#).unwrap();
        assert!(matches!(e, Event::Error { query: None, .. }));
    }

    #[test]
    fn lyrics_round_trip() {
        assert_eq!(
            json(&Command::Lyrics { open: true }),
            r#"{"cmd":"lyrics","open":true}"#
        );
        let parse = |rest: &str| {
            let line = format!(r#"{{"event":"lyrics","status":{rest}}}"#);
            match serde_json::from_str(&line).unwrap() {
                Event::Lyrics(lyrics) => lyrics,
                e => panic!("{e:?}"),
            }
        };
        assert!(matches!(parse(r#""waiting""#), Lyrics::Waiting));
        assert!(matches!(parse(r#""missing""#), Lyrics::Missing));
        assert!(matches!(
            parse(r#""failed","message":"m""#),
            Lyrics::Failed { .. }
        ));
        let ready = r#""ready","title":"t","artist":"a","lines":[{"time":1.5,"text":"x"},{"time":null,"text":""}]"#;
        assert!(
            matches!(parse(ready), Lyrics::Ready { lines, .. } if lines[0].time == Some(1.5) && lines[1].time.is_none())
        );
    }

    #[test]
    fn current_and_playlists_deserialize() {
        let line = r#"{"event":"state","playback":"playing","current":{"label":"l","state":"ready","title":"t","artist":null,"link":null},"position":1.5,"duration":200,"volume":50,"upcoming":[{"label":"n","state":"preparing"}]}"#;
        let e: Event = serde_json::from_str(line).unwrap();
        assert!(
            matches!(e, Event::State(StateEvent { current: Some(c), .. }) if c.title == "t" && c.state == ItemState::Ready)
        );
        let line = r#"{"event":"playlists","playlists":[{"name":"p","songs":[{"name":"s","link":null}]}]}"#;
        let e: Event = serde_json::from_str(line).unwrap();
        assert!(matches!(e, Event::Playlists { playlists } if playlists[0].songs[0].name == "s"));
    }
}
