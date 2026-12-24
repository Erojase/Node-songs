//! Runs the engine as a child process and talks JSON lines to it.

use crate::protocol::{self, Event};
use futures::channel::mpsc::{UnboundedReceiver, unbounded};
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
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

pub fn engine_command() -> Command {
    let dir = std::env::var_os("SOUNDBOUND_ENGINE_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let exe = std::env::current_exe().unwrap_or_default();
            exe.parent()
                .map(|d| d.join("engine"))
                .unwrap_or_else(|| "engine".into())
        });
    let node = dir.join("node.exe");
    let mut cmd = Command::new(if node.is_file() { node } else { "node".into() });
    cmd.arg(dir.join("engine.js"));
    if std::env::var_os("SOUNDBOUND_DATA_DIR").is_none() {
        if let Some(data) = dirs::data_local_dir() {
            cmd.env("SOUNDBOUND_DATA_DIR", data.join("Soundbound"));
        }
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
            matches!(first, Some(Event::Error { ref message }) if message == "{\"cmd\":\"toggle\"}\n"),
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
