// macOS Now Playing helper (menu bar / Control Center / media keys).
// stdin:  one JSON state per line (see NowPlayingState in platform/nowplaying.ts)
// stdout: one command per line: play | pause | toggle | next | seek <seconds>
import AppKit
import MediaPlayer

struct State: Decodable {
    let state: String
    let title: String?
    let artist: String?
    let duration: Double?
    let position: Double?
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited) // no Dock icon, never takes focus

let info = MPNowPlayingInfoCenter.default()
let commands = MPRemoteCommandCenter.shared()

func send(_ line: String) {
    print(line)
    fflush(stdout)
}

// macOS lists a player only once it has command handlers.
for (command, name) in [(commands.playCommand, "play"), (commands.pauseCommand, "pause"),
                        (commands.togglePlayPauseCommand, "toggle"), (commands.nextTrackCommand, "next")] {
    command.addTarget { _ in send(name); return .success }
}
commands.changePlaybackPositionCommand.addTarget { event in
    guard let e = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
    send("seek \(e.positionTime)")
    return .success
}

func apply(_ s: State) {
    guard s.state != "stopped", let title = s.title else {
        info.nowPlayingInfo = nil
        info.playbackState = .stopped
        return
    }
    let playing = s.state == "playing"
    var now: [String: Any] = [
        MPMediaItemPropertyTitle: title,
        MPNowPlayingInfoPropertyElapsedPlaybackTime: s.position ?? 0,
        MPNowPlayingInfoPropertyPlaybackRate: playing ? 1.0 : 0.0,
    ]
    if let artist = s.artist { now[MPMediaItemPropertyArtist] = artist }
    if let duration = s.duration { now[MPMediaItemPropertyPlaybackDuration] = duration }
    info.nowPlayingInfo = now
    info.playbackState = playing ? .playing : .paused
}

Thread.detachNewThread {
    while let line = readLine() {
        guard let s = try? JSONDecoder().decode(State.self, from: Data(line.utf8)) else { continue }
        DispatchQueue.main.async { apply(s) }
    }
    exit(0) // parent closed the pipe
}
app.run()
