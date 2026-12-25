//! Runs the engine as a child process and talks JSON lines to it.

use crate::protocol::{self, Event};
use futures::channel::mpsc::{UnboundedReceiver, unbounded};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::time::{Duration, Instant};

pub struct Engine {
    child: Child,
    stdin: Option<ChildStdin>,
}

impl Engine {
    pub fn spawn(mut cmd: Command) -> std::io::Result<(Engine, UnboundedReceiver<Event>)> {
        let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().expect("stdout is piped");
        let (tx, rx) = unbounded();
        std::thread::spawn(move || {
            // Bytes, not lines(): invalid UTF-8 must not end the stream.
            for line in BufReader::new(stdout).split(b'\n').map_while(Result::ok) {
                if let Ok(event) = serde_json::from_slice(&line) {
                    // Keep draining without a receiver, so the child never blocks on a full pipe.
                    let _ = tx.unbounded_send(event);
                }
            }
            let _ = tx.unbounded_send(Event::Closed);
        });
        Ok((Engine { child, stdin }, rx))
    }

    pub fn send(&mut self, c: &protocol::Command) -> std::io::Result<()> {
        let mut line = serde_json::to_string(c)?;
        line.push('\n');
        let stdin = self.stdin.as_mut().expect("stdin is open until drop");
        stdin.write_all(line.as_bytes())
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        // EOF on stdin asks the engine to exit, which also stops mpv.
        self.stdin = None;
        let deadline = Instant::now() + Duration::from_secs(3);
        while matches!(self.child.try_wait(), Ok(None)) {
            if Instant::now() >= deadline {
                let _ = self.child.kill();
                let _ = self.child.wait();
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

/// Where the engine's stderr goes in a release build, which has no console. Starts over once it is large.
fn open_log(data: &Path) -> std::io::Result<File> {
    fs::create_dir_all(data)?;
    let path = data.join("engine.log");
    if fs::metadata(&path).is_ok_and(|m| m.len() > 1_000_000) {
        fs::remove_file(&path)?;
    }
    OpenOptions::new().create(true).append(true).open(path)
}

pub fn engine_command() -> Command {
    let dir = std::env::var_os("SOUNDBOUND_ENGINE_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let exe = std::env::current_exe().unwrap_or_default();
            let Some(beside) = exe.parent().map(|d| d.join("engine")) else {
                return "engine".into();
            };
            // a macOS bundle keeps non-executables out of Contents/MacOS, or it cannot be signed
            let bundled = beside.with_file_name("../Resources/engine");
            if cfg!(target_os = "macos") && !beside.is_dir() && bundled.is_dir() {
                bundled
            } else {
                beside
            }
        });
    let node = dir.join(if cfg!(windows) { "node.exe" } else { "node" });
    let mut cmd = Command::new(if node.is_file() { node } else { "node".into() });
    cmd.arg(dir.join("engine.js"));
    let data = std::env::var_os("SOUNDBOUND_DATA_DIR")
        .map(PathBuf::from)
        .or_else(|| Some(dirs::data_local_dir()?.join("Soundbound")));
    if let Some(data) = data {
        // Best effort: the app works without a log.
        if !cfg!(debug_assertions)
            && let Ok(log) = open_log(&data)
        {
            cmd.stderr(log);
        }
        cmd.env("SOUNDBOUND_DATA_DIR", data);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures::{StreamExt, executor::block_on_stream};
    use std::time::Instant;

    fn node(script: &str) -> (Engine, futures::channel::mpsc::UnboundedReceiver<Event>) {
        let mut cmd = Command::new("node");
        cmd.args(["-e", script]);
        Engine::spawn(cmd).unwrap()
    }

    #[test]
    fn engine_child_exit_yields_closed() {
        let (_engine, rx) = node("process.exit(1)");
        assert!(matches!(block_on_stream(rx).next(), Some(Event::Closed)));
    }

    #[test]
    fn garbage_lines_are_skipped() {
        let (_engine, rx) = node("console.log('junk')");
        let events: Vec<_> = futures::executor::block_on(rx.collect());
        assert!(matches!(events[..], [Event::Closed]), "{events:?}");
    }

    #[test]
    fn send_writes_one_line() {
        let (mut engine, rx) = node(
            "process.stdin.once('data', d => console.log(JSON.stringify({event:'error', message:String(d)})))",
        );
        engine.send(&protocol::Command::Toggle).unwrap();
        let first = block_on_stream(rx).next();
        assert!(
            matches!(first, Some(Event::Error { ref message, .. }) if message == "{\"cmd\":\"toggle\"}\n"),
            "{first:?}"
        );
    }

    #[test]
    fn drop_kills_a_child_that_ignores_stdin_eof() {
        let (engine, _rx) = node("setInterval(() => {}, 1000)");
        let start = Instant::now();
        drop(engine);
        assert!(
            (3..6).contains(&start.elapsed().as_secs()),
            "{:?}",
            start.elapsed()
        );
    }

    #[test]
    fn engine_stderr_is_appended_to_a_bounded_log() {
        let data = std::env::temp_dir().join(format!("soundbound-log-{}", std::process::id()));
        let path = data.join("engine.log");
        for _ in 0..2 {
            let mut cmd = Command::new("node");
            cmd.args(["-e", "console.error('oops')"])
                .stderr(open_log(&data).unwrap());
            let (_engine, rx) = Engine::spawn(cmd).unwrap();
            let _: Vec<_> = futures::executor::block_on(rx.collect());
        }
        assert_eq!(fs::read_to_string(&path).unwrap(), "oops\noops\n");
        fs::write(&path, vec![b'x'; 1_000_001]).unwrap();
        drop(open_log(&data).unwrap());
        assert_eq!(fs::metadata(&path).unwrap().len(), 0);
        fs::remove_dir_all(data).unwrap();
    }

    #[test]
    fn engine_command_points_next_to_the_executable() {
        if std::env::var_os("SOUNDBOUND_ENGINE_DIR").is_some() {
            return;
        }
        let script = std::env::current_exe()
            .unwrap()
            .parent()
            .unwrap()
            .join("engine")
            .join("engine.js");
        assert_eq!(
            engine_command().get_args().collect::<Vec<_>>(),
            [script.as_os_str()]
        );
    }
}
