//! What the window shows, built from engine events. No UI types here.

use crate::protocol::{
    Command, Event, ItemState, LyricLine, Lyrics, Playback, PlaylistView, SearchResult, SettingsView, StateEvent, ImportView, LibraryView,
};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

pub struct Results {
    pub query: String,
    pub songs: Vec<SearchResult>,
}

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
    /// The playlist being created is a new name for an old one.
    pub renaming: bool,
    /// The new name, as the engine has it, of a playlist that was just renamed.
    pub renamed: Option<String>,
    /// The playlist a song is being added to.
    pub adding_to: Option<String>,
    /// What just happened out of sight, such as a song going into a playlist.
    pub notice: Option<String>,
    pub library: Option<LibraryView>,
    /// The running import.
    pub import: Option<ImportView>,
    /// The search whose answer is awaited.
    pub searching: Option<String>,
    /// The songs to choose from, until one plays or the user goes back.
    pub results: Option<Results>,
    /// Set while the lyrics are open, even under a search.
    pub lyrics: Option<Lyrics>,
    /// As last sent by the engine.
    pub settings: Option<SettingsView>,
    /// The settings take the main area.
    pub settings_open: bool,
    /// Images by song link, as they arrive.
    covers: HashMap<String, Arc<Path>>,
}

impl Model {
    pub fn sent(&mut self, command: &Command) {
        match command {
            Command::PlaylistAdd { name, .. } => {
                self.adding = true;
                self.adding_to = Some(name.clone());
                self.notice = None;
            }
            Command::PlaylistCreate { name } => {
                self.creating = Some(name.clone());
                self.renaming = false;
            }
            Command::PlaylistRename { to, .. } => {
                self.creating = Some(to.clone());
                self.renaming = true;
            }
            Command::PlaylistMove { .. } => self.removing = true,
            Command::PlaylistImport { .. } => self.notice = None,
            Command::PlaylistRemoveSong { .. } => self.removing = true,
            Command::Search { query } => {
                self.searching = Some(query.clone());
                self.settings_open = false;
            }
            Command::Lyrics { open } => {
                self.lyrics = open.then_some(Lyrics::Loading);
                self.settings_open &= !open;
            }
            Command::Enqueue { link, .. } => {
                let songs = self.results.iter_mut().flat_map(|r| &mut r.songs);
                for song in songs.filter(|s| s.link == *link) {
                    song.queued = true;
                }
            }
            _ => {}
        }
    }

    /// Returns true when the playlists must be requested again: a failed add may
    /// still have created the playlist. Only once, so a failing refresh cannot loop.
    pub fn apply(&mut self, e: Event) -> bool {
        match e {
            Event::State(state) => self.state = Some(state),
            Event::Settings(settings) => self.settings = Some(settings),
            Event::Playlists { playlists } => {
                // By novelty, not by name: the engine may store the accents of a name differently.
                let is_new = |p: &PlaylistView| !self.playlists.iter().any(|q| q.name == p.name);
                let new = playlists.iter().find(|p| is_new(p)).map(|p| p.name.clone());
                if let Some(new) = new {
                    self.created = self.creating.take();
                    if std::mem::take(&mut self.renaming) {
                        self.renamed = Some(new);
                    }
                }
                // Only an add changes a song count while one is in flight.
                if self.adding && let Some(name) = self.adding_to.take() {
                    self.notice = Some(format!("Added to {name}"));
                }
                self.playlists = playlists;
                self.removing = false;
                self.adding = false;
            }
            Event::Cover { link, path } => {
                self.covers.insert(link, path.into());
            }
            Event::Library(library) => self.library = Some(library),
            Event::Import(import) => {
                if !import.finished {
                    self.import = Some(import);
                } else {
                    self.import = None;
                    // An import that found nothing already sent its error.
                    if import.total > 0 {
                        self.notice = Some(import_summary(&import));
                    }
                }
            }
            Event::Lyrics(lyrics) => {
                if let Lyrics::Failed { message } = &lyrics {
                    eprintln!("engine lyrics: {message}");
                }
                // An answer can cross with the user closing them.
                if self.lyrics.is_some() {
                    self.lyrics = Some(lyrics);
                }
            }
            Event::Results { query, results } => {
                if self.searching.as_ref() == Some(&query) {
                    self.searching = None;
                    self.results = Some(Results {
                        query,
                        songs: results,
                    });
                }
            }
            Event::Error {
                message,
                query: query @ Some(_),
            } => {
                eprintln!("engine error: {message}");
                if self.searching == query {
                    self.searching = None;
                    self.error = Some(friendly_error(&message));
                }
            }
            Event::Error {
                message,
                query: None,
            } => {
                eprintln!("engine error: {message}");
                self.error = Some(friendly_error(&message));
                self.removing = false;
                self.creating = None;
                self.adding_to = None;
                return std::mem::take(&mut self.adding);
            }
            Event::Closed => {
                self.closed = true;
                self.import = None;
                self.searching = None;
                self.lyrics = None;
            }
        }
        false
    }

    pub fn cover(&self, link: Option<&str>) -> Option<&Arc<Path>> {
        self.covers.get(link?)
    }

    /// The cover that stands for a playlist: that of its first song with a link.
    pub fn playlist_cover(&self, playlist: &PlaylistView) -> Option<&Arc<Path>> {
        self.cover(playlist.songs.iter().find_map(|s| s.link.as_deref()))
    }

    /// The search, or its results, take the main area.
    pub fn browsing(&self) -> bool {
        self.searching.is_some() || self.results.is_some()
    }

    pub fn lyrics_shown(&self) -> bool {
        self.lyrics.is_some() && !self.browsing() && !self.settings_open
    }

    /// The line being sung, in timed lyrics.
    pub fn lyric_line(&self) -> Option<usize> {
        let position = self.state.as_ref()?.position;
        let Some(Lyrics::Ready { lines, .. }) = &self.lyrics else {
            return None;
        };
        let sung = |line: &LyricLine| line.time.is_some_and(|time| time <= position);
        lines.partition_point(sung).checked_sub(1)
    }

    pub fn close_search(&mut self) {
        self.searching = None;
        self.results = None;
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

    /// No current song and nothing queued.
    pub fn empty(&self) -> bool {
        self.state
            .as_ref()
            .is_none_or(|s| s.current.is_none() && s.upcoming.is_empty())
    }

    /// How to start when nothing plays. A queue can be there from the last session.
    pub fn start_hint(&self) -> &'static str {
        if self.state.as_ref().is_some_and(|s| !s.upcoming.is_empty()) {
            "Press Next to play your queue, or type a song or artist above."
        } else {
            "Type a song or artist above and press Enter, then choose from the results."
        }
    }
}

fn import_summary(import: &ImportView) -> String {
    let mut text = format!("Imported {} into {}", song_count(import.added as usize), import.name);
    if import.skipped > 0 {
        text += &format!(", {} already there", import.skipped);
    }
    if import.failed > 0 {
        text += &format!(", {} not found", import.failed);
    }
    text
}

pub fn format_time(seconds: f64) -> String {
    let s = seconds as u64; // saturates: negative and NaN become 0
    format!("{}:{:02}", s / 60, s % 60)
}

pub fn song_count(count: usize) -> String {
    format!("{count} {}", if count == 1 { "song" } else { "songs" })
}

/// A video title without the parts that only describe the video, for display.
/// A part goes only when every word in it is on the list, so "(Live)",
/// "(Remastered 2011)" and remix names stay.
pub fn clean_title(title: &str) -> String {
    let mut text = title.to_string();
    while let Some((start, end)) = junk_group(&text) {
        let (before, after) = (text[..start].trim_end(), text[end..].trim_start());
        let gap = if before.is_empty() || after.is_empty() || after.starts_with([')', ']', '】']) {
            ""
        } else {
            " "
        };
        text = format!("{before}{gap}{after}");
    }
    if text.split(['|', '｜']).any(is_junk) {
        let kept: Vec<&str> = text
            .split(['|', '｜'])
            .map(str::trim)
            .filter(|part| !part.is_empty() && !is_junk(part))
            .collect();
        text = kept.join(" | ");
    }
    // Only with "official": "Video" and "Audio" are also song names.
    for dash in [" - ", " – ", " — "] {
        if let Some((song, tail)) = text.rsplit_once(dash)
            && is_junk(tail)
            && words(tail).any(|w| matches!(w.as_str(), "official" | "oficial"))
        {
            text = song.to_string();
        }
    }
    if text == title {
        return text;
    }
    let separator = |c: char| c.is_whitespace() || "-–—|｜".contains(c);
    let text = text.trim_matches(separator);
    if text.chars().any(char::is_alphanumeric) {
        text.to_string()
    } else {
        title.to_string()
    }
}

/// The byte range of the first bracketed group that is only video junk.
fn junk_group(text: &str) -> Option<(usize, usize)> {
    text.char_indices().find_map(|(start, open)| {
        let close = match open {
            '(' => ')',
            '[' => ']',
            '【' => '】',
            _ => return None,
        };
        let inner = start + open.len_utf8();
        let end = inner + text[inner..].find(close)?;
        is_junk(&text[inner..end]).then_some((start, end + close.len_utf8()))
    })
}

fn words(text: &str) -> impl Iterator<Item = String> {
    text.to_lowercase()
        .replace("m/v", "mv")
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect::<Vec<_>>()
        .into_iter()
}

fn is_junk(text: &str) -> bool {
    // Words that say it is about the video, and words that only go along with them.
    const VIDEO: &str = " official oficial video vídeo audio lyric lyrics letra visualizer visualiser \
        videoclip mv hd hq uhd 4k 8k 720p 1080p 1440p 2160p 60fps ";
    const FILLER: &str = " music musical clip with con full ultra high quality fps 60 ";
    let listed = |list: &str, word: &str| list.contains(&format!(" {word} "));
    words(text).any(|w| listed(VIDEO, &w))
        && words(text).all(|w| listed(VIDEO, &w) || listed(FILLER, &w))
}

/// A short sentence for the message, in place of the engine's technical message.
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
    const PLAIN: [&str; 7] = [
        "Nothing queued after this song",
        "Playlist \"",
        "No playlist \"",
        "Already in \"",
        "No results for \"",
        "Only YouTube links are supported",
        "That is a playlist link.",
    ];
    let couldnt = |verb: &str, song: Option<&str>| {
        let song = song.map_or("that song".to_string(), |name| {
            format!(
                "\"{}\"",
                clean_title(name).chars().take(60).collect::<String>()
            )
        });
        format!(
            "Couldn't {verb} {song}. It may be unavailable, or your internet connection may be down."
        )
    };
    let ytdlp = [": yt-dlp failed:", ": yt-dlp produced no file"]
        .iter()
        .find_map(|marker| message.split_once(marker));

    let text = if message.starts_with("Could not open that link") {
        "Couldn't open that link. The song may be unavailable, or your internet connection may be down."
            .to_string()
    } else if let Some(query) = named("Could not search for \"") {
        let query: String = query.chars().take(60).collect();
        format!("Couldn't search for \"{query}\". Check your internet connection and try again.")
    } else if message.starts_with("queue stopped after") {
        "Several songs in a row couldn't play. They may be unavailable, or your internet connection may be down. Press Next to retry."
            .to_string()
    } else if let Some(name) = named("Could not finish \"") {
        let name: String = clean_title(name).chars().take(60).collect();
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

pub fn lyrics_error(message: &str) -> &'static str {
    // The service answered, so the connection is fine.
    if message.starts_with("Lyrics provider") {
        "The lyrics service isn't available right now. Try again in a moment."
    } else {
        "Couldn't load the lyrics. Check your internet connection and try again."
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
    fn counts_songs() {
        assert_eq!(song_count(0), "0 songs");
        assert_eq!(song_count(1), "1 song");
    }

    #[test]
    fn titles_lose_video_junk() {
        for (raw, want) in [
            (
                "a-ha - Take On Me (Official Music Video)",
                "a-ha - Take On Me",
            ),
            ("Song [Official HD Video]", "Song"),
            ("Song (Official Video) [4K]", "Song"),
            ("Song (Official Video) | 4K Ultra HD", "Song"),
            ("Song | Artist | Official Video", "Song | Artist"),
            ("[M/V] IU - Palette", "IU - Palette"),
            ("Canción (Video Oficial)", "Canción"),
            ("Song (feat. X [Official Audio])", "Song (feat. X)"),
            ("Song (Lyric Video) (Live)", "Song (Live)"),
            ("Artist - Song - Official Video", "Artist - Song"),
            ("Song - (Lyrics)", "Song"),
        ] {
            assert_eq!(clean_title(raw), want, "{raw}");
        }
    }

    #[test]
    fn titles_keep_what_matters() {
        for title in [
            "Bohemian Rhapsody (Remastered 2011)",
            "Song (Live)",
            "Song (Official Live Video)",
            "Song (Skrillex Remix)",
            "Song (Official Remix)",
            "Song (Radio Edit) [4K Remaster]",
            "Song | Live at Wembley 4K",
            "India.Arie - Video",
            "Video Killed the Radio Star",
            "Face the Music (Clip",
            "Face (Music)",
            "  odd   spacing - ",
            "(Official Video)",
            "4K | HD",
            "- (Official Audio) -",
            "",
        ] {
            assert_eq!(clean_title(title), title);
        }
    }

    #[test]
    fn applies_events() {
        let mut m = Model::default();
        m.apply(Event::Error {
            message: "no".into(),
            query: None,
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
        assert!(m.start_hint().contains("press Enter"));
        let state = r#"{"event":"state","playback":"idle","current":{"label":"x","state":"preparing","title":"x","artist":null,"link":null},"position":0,"duration":null,"volume":40,"upcoming":[]}"#;
        m.apply(serde_json::from_str(state).unwrap());
        assert!(m.loading());
        let queued = r#"{"event":"state","playback":"idle","current":null,"position":0,"duration":null,"volume":40,"upcoming":[{"label":"x","state":"queued"}]}"#;
        m.apply(serde_json::from_str(queued).unwrap());
        assert!(m.start_hint().contains("Press Next"));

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
            query: None,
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
            query: None,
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

    fn results(query: &str) -> Event {
        let line = format!(
            r#"{{"event":"results","query":"{query}","results":[{{"title":"t","artist":null,"durationSec":null,"link":"l"}},{{"title":"u","artist":null,"durationSec":null,"link":"m"}}]}}"#
        );
        serde_json::from_str(&line).unwrap()
    }

    fn search(m: &mut Model, query: &str) {
        m.sent(&Command::Search {
            query: query.into(),
        });
    }

    #[test]
    fn a_search_shows_its_results_until_closed() {
        let mut m = Model::default();
        search(&mut m, "a");
        assert_eq!(m.searching.as_deref(), Some("a"));
        m.apply(failed()); // about something else
        assert!(m.searching.is_some());
        m.apply(results("a"));
        assert_eq!(m.searching, None);
        assert_eq!(m.results.as_ref().unwrap().songs.len(), 2);

        // Queueing and playing both leave the list open.
        m.sent(&Command::Enqueue {
            query: "u".into(),
            link: "m".into(),
        });
        let songs = &m.results.as_ref().unwrap().songs;
        assert_eq!((songs[0].queued, songs[1].queued), (false, true));
        m.sent(&Command::Play {
            query: "t".into(),
            link: "l".into(),
        });
        assert!(m.browsing());
    }

    #[test]
    fn only_the_awaited_search_is_shown() {
        let mut m = Model::default();
        search(&mut m, "a");
        search(&mut m, "b");
        m.apply(results("a"));
        assert!(m.results.is_none() && m.searching.is_some());
        m.apply(results("b"));
        assert!(m.browsing());
        m.close_search();
        assert!(!m.browsing());

        search(&mut m, "c");
        m.close_search();
        m.apply(results("c"));
        assert!(!m.browsing());
    }

    #[test]
    fn a_failed_search_ends_and_disturbs_nothing_else() {
        let mut m = Model::default();
        search(&mut m, "a");
        m.sent(&Command::PlaylistCreate { name: "p".into() });
        let failed = |query: &str| Event::Error {
            message: format!("No results for \"{query}\""),
            query: Some(query.into()),
        };
        m.apply(failed("a"));
        assert_eq!(m.searching, None);
        assert_eq!(m.error.as_deref(), Some("No results for \"a\""));
        assert!(m.creating.is_some());

        // Nobody waits for it any more.
        m.error = None;
        m.apply(failed("b"));
        assert_eq!(m.error, None);

        search(&mut m, "c");
        m.apply(Event::Closed);
        assert!(!m.browsing());
    }

    #[test]
    fn search_errors_read_well() {
        for plain in [
            r#"No results for "a""#,
            "Only YouTube links are supported",
            "That is a playlist link. Paste the link of one song",
        ] {
            assert_eq!(friendly_error(plain), plain);
        }
        assert_eq!(
            friendly_error(r#"Could not search for "a" (yt-dlp failed: x)"#),
            r#"Couldn't search for "a". Check your internet connection and try again."#
        );
        assert_eq!(
            friendly_error("Could not open that link (radio: yt-dlp failed: x)"),
            "Couldn't open that link. The song may be unavailable, or your internet connection may be down."
        );
    }

    fn at(position: f64) -> Event {
        let state = format!(
            r#"{{"event":"state","playback":"playing","current":null,"position":{position},"duration":9,"volume":40,"upcoming":[]}}"#
        );
        serde_json::from_str(&state).unwrap()
    }

    #[test]
    fn lyrics_follow_the_song() {
        let ready = |time: &str| -> Event {
            let line = format!(
                r#"{{"event":"lyrics","status":"ready","title":"t","artist":"a","lines":[{{"time":{time},"text":"x"}},{{"time":{time},"text":"y"}},{{"time":null,"text":"z"}}]}}"#
            );
            serde_json::from_str(&line).unwrap()
        };
        let mut m = Model::default();
        m.apply(ready("1.5"));
        assert!(m.lyrics.is_none(), "nobody opened them");
        m.sent(&Command::Lyrics { open: true });
        assert!(m.lyrics_shown() && matches!(m.lyrics, Some(Lyrics::Loading)));
        m.apply(ready("1.5"));
        for (position, line) in [(0., None), (1.4, None), (1.5, Some(1)), (8., Some(1))] {
            m.apply(at(position));
            assert_eq!(m.lyric_line(), line, "{position}");
        }
        m.apply(ready("null"));
        assert_eq!(m.lyric_line(), None);

        // A search goes over them, and going back finds them again.
        search(&mut m, "a");
        assert!(!m.lyrics_shown());
        m.close_search();
        assert!(m.lyrics_shown());
        m.sent(&Command::Lyrics { open: false });
        assert!(!m.lyrics_shown());
        m.sent(&Command::Lyrics { open: true });
        m.apply(Event::Closed);
        assert!(!m.lyrics_shown());
    }

    #[test]
    fn lyrics_errors_read_well() {
        for (raw, want) in [
            ("Lyrics provider rate limit; retry after 30s", "service"),
            ("Lyrics provider HTTP 502", "service"),
            ("fetch failed", "connection"),
        ] {
            assert!(lyrics_error(raw).contains(want), "{raw}");
        }
    }

    #[test]
    fn covers_are_found_by_link() {
        let mut m = Model::default();
        m.apply(playlists(
            r#"[{"name":"a","songs":[{"name":"x","link":null},{"name":"y","link":"l"}]},{"name":"b","songs":[]}]"#,
        ));
        assert!(m.playlist_cover(&m.playlists[0]).is_none());
        m.apply(serde_json::from_str(r#"{"event":"cover","link":"l","path":"/c/l.jpg"}"#).unwrap());
        assert_eq!(m.cover(Some("l")).unwrap().to_str(), Some("/c/l.jpg"));
        assert!(m.cover(None).is_none() && m.cover(Some("m")).is_none());
        assert!(m.playlist_cover(&m.playlists[0]).is_some());
        assert!(m.playlist_cover(&m.playlists[1]).is_none());
    }

    #[test]
    fn blank_search_sends_nothing() {
        assert_eq!(query("  \t"), None);
        assert_eq!(query(" abba ").as_deref(), Some("abba"));
    }

    #[test]
    fn a_rename_reports_the_new_name() {
        let mut m = Model::default();
        let lists = |name: &str| Event::Playlists {
            playlists: vec![PlaylistView {
                name: name.into(),
                songs: vec![],
            }],
        };
        m.apply(lists("old"));
        m.sent(&Command::PlaylistRename {
            name: "old".into(),
            to: "new".into(),
        });
        m.apply(lists("new"));
        assert_eq!(m.renamed.as_deref(), Some("new"));
    }

    #[test]
    fn a_finished_import_is_summed_up() {
        let mut m = Model::default();
        let import = |finished| {
            Event::Import(ImportView {
                name: "mix".into(),
                done: 3,
                total: 3,
                added: 1,
                skipped: 1,
                failed: 1,
                finished,
            })
        };
        m.apply(import(false));
        assert!(m.import.is_some() && m.notice.is_none());
        m.apply(import(true));
        assert!(m.import.is_none());
        assert_eq!(
            m.notice.as_deref(),
            Some("Imported 1 song into mix, 1 already there, 1 not found")
        );
    }
}
