//! JSON-lines protocol of the TypeScript engine (`engine-core.ts`).

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "cmd", rename_all = "lowercase")]
pub enum Command {
    Play {
        query: String,
    },
    Enqueue {
        query: String,
    },
    Toggle,
    Next,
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
    Error {
        message: String,
    },
    /// Not sent by the engine: the client adds it when the engine's stdout ends.
    #[serde(skip)]
    Closed,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StateEvent {
    pub playback: Playback,
    pub current: Option<Current>,
    pub position: f64,
    pub duration: Option<f64>,
    pub volume: f64,
    pub upcoming: Vec<ItemView>,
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
    #[allow(dead_code)] // sent by the engine, not shown
    pub link: Option<String>,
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
            json(&Command::Play { query: "x".into() }),
            r#"{"cmd":"play","query":"x"}"#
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
