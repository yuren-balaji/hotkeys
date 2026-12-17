# Antigravity Hotkeys

Hotkey overrides and sequential "leader key" shortcuts for Obsidian.

## Install

1. Copy this whole folder to `<your vault>/.obsidian/plugins/antigravity-hotkeys/`
   (the folder name should match the plugin id in `manifest.json`).
2. In Obsidian: **Settings → Community plugins → turn off Restricted mode → reload → enable "Antigravity Hotkeys"**.

You only need `main.js` and `manifest.json` to run it. The rest is source code.

## Default shortcuts

| Keys | Action |
|---|---|
| `Ctrl+Shift+N` | New note in the current folder (`Untitled`, `Untitled 1`, …) |
| `Ctrl+G` | Open graph view |
| `Ctrl+T` then `T` | Open today's daily note |
| `Ctrl+R` | Command palette |
| `Ctrl+B` | New folder ("Base", "Base 1", …) in the vault root |
| `o` `o` | Quick switcher |
| `o` `r` | Random note (needs the `zk-prefixer` plugin) |
| `c` `c` | Open (or create) `Dashboard.canvas` |
| `Shift+C` `Shift+C` | New canvas in the current folder |
| `Shift+M` | Start/stop audio recorder (needs the core "Audio recorder" plugin) |

`Ctrl+B` normally toggles **bold** and `Ctrl+R` is a reload key in some setups. This plugin overrides them by design.
Change or remove any of these in **Settings → Antigravity Hotkeys**.

## How it behaves

- **Typing is never hijacked.** Shortcuts made of plain keys (`o o`, `c c`, `Shift+M`) only fire when you are *not*
  typing in a note, text box or dialog. Shortcuts that include Ctrl/Alt/Cmd work everywhere.
  (There is a setting to turn the protection off. It is not recommended.)
- **Sequences.** Separate keys with a space: `o o`, `ctrl+t t`. After the first key the status bar shows what you've
  typed so far (e.g. `ctrl+t …`). If you wait longer than the *sequence timeout* (default 500 ms) it resets.
- **Any command works.** The right-hand box takes any Obsidian command ID. Start typing for suggestions.
  Unknown IDs show a message instead of failing silently.
- **Add keymap → Record.** Press *Record*, then press the keys you want. It captures chords and sequences for you.
- If you map both `o` and `o o`, the shorter one always wins and `o o` can never fire. The plugin warns you.
- Old settings using `ctrl+t+t` are converted automatically to `ctrl+t t`.

## Build from source

```
npm install
npm run build     # type-checks, then writes main.js
npm test          # unit tests + a smoke test of the built plugin against a mocked Obsidian API
npm run dev       # rebuilds on every change
```
