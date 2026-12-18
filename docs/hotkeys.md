# Global hotkeys (work while another app is focused)

Implemented in `hotkeys.ts` on top of `node-global-key-listener`. Reacts on key UP only; double fires within 150 ms are ignored.

## What works / what is unverified

Proven from the library source and the `MacKeyServer` binary (not by pressing keys):
- The mac server is a CGEventTap (`CGEventTapCreate`) emitting only `KEYBOARD`/`MOUSE` lines. The mac key table (`MacGlobalKeyLookup`) has no media-key entries at all. macOS media keys arrive as NX_SYSDEFINED system events, not key down/up, so the old `VK_MEDIA_PLAY_PAUSE` match (a Windows name) can never match on macOS.
- Reported reliably on mac: modifiers (`LEFT/RIGHT CTRL`, `ALT`, `SHIFT`, `META`), `SPACE`, F-keys, arrows.
- The server binary is x86_64 only (needs Rosetta on Apple Silicon).
- Missing permission: the server prints "Failed to create event tap..." on stderr. `addListener` still resolves (it resolves on process spawn), so nothing visibly fails. `hotkeys.ts` watches stderr and the exit code and reports `unavailable` with a reason, logged to `hotkeys.log`.

Unverified (needs a human):
- Whether the tap mask excludes NX_SYSDEFINED (suspected, strongly implied by the key table and the binary's strings, but the mask was not decoded). Treat the physical media key as NOT working on macOS unless `HOTKEY_DEBUG` shows it.
- That the permission-failure path actually triggers `unavailable` (depends on the server exiting after the message).
- Windows/Linux media key names (`VK_MEDIA_PLAY_PAUSE`, X11 equivalents) are from the library tables only.

## Default bindings
- Media play/pause names (win/x11, harmless on mac).
- Fallback chord: **Ctrl+Alt+Space** (either Ctrl/Alt). Uses only keys the mac server reports.

## Grant the macOS permission
System Settings > Privacy & Security > Accessibility (and Input Monitoring): add the terminal app you launch from (Terminal, iTerm, VS Code...), then restart the app.

## Discover your real key name
```
HOTKEY_DEBUG=1 npm start
```
Press keys while another window is focused, then `cat hotkeys.log` (in the app dir). Each line is `UP name=<name> _nameRaw=<raw>`. A media key that logs nothing is not visible to this library.

## Edit the binding
Syntax: modifiers joined with `+`, last token is the key (matches `name` or `_nameRaw`, case-insensitive). Modifiers: `CTRL ALT SHIFT META`.
- Env: `HOTKEY_PLAY_PAUSE="F8,CTRL+SHIFT+P" npm start`
- Or `hotkeys.json` in the app dir: `{ "play_pause": ["F8"] }`

Either replaces the default chord (media names are always active). Note F8 on a Mac only reaches the app if "Use F1, F2, etc. keys as standard function keys" is on (or Fn is held).
