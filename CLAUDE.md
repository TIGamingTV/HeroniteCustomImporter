# CLAUDE.md

Guidance for AI assistants (and new contributors) working in this repository.

## What this project is

**Heronite Custom Importer** is a general extension for [Heronite](https://github.com/RafaelGoulartB/Heronite)
(id `custom-importer`). It adds **Import downloaded game…** (Add-game menu, ☰ menu, command palette), a
3-step wizard that moves the real game folder of a download into a storage location, sends the leftover
wrapper to the trash, adds the game (installed, starting the chosen program), cleans its name of
scene/repacker tags, and fetches its metadata. It is the port of
[PlayniteCustomImporter](https://github.com/TIGamingTV/PlayniteCustomImporter) (C#/WPF).

## Tech stack & constraints

- **The extension is JavaScript** (ES modules). Heronite (Rust) runs every extension in a sandboxed QuickJS
  process; a package may hold only `extension.toml`, `.js`/`.mjs` modules, `assets/`, an icon, a README and
  a licence. **No native code, no WASM, no npm dependencies** in `extension/`.
- No Node or browser APIs in `extension/`: only standard JS plus `setTimeout`, and the host through
  `ctx.call(op, args)`.
- The extension never sees an absolute path. Folders are **handles** the user granted (`files.pick` /
  `folder` settings / `pickFolder` effects); every file op is `(handle, rel)` with `/` separators.
- Docs: Heronite's `docs/extension/extensions.md`. When docs are thin, the source is the truth:
  `crates/ext/src/{broker,fs_broker,hui,manifest,schema}.rs` of the pinned commit.
- **Tooling is Rust** (`devtools/`, pinned to a Heronite commit) and Node (unit tests).

## Project layout

| Path | Purpose |
|------|---------|
| `extension/extension.toml` | Manifest. Unknown keys are refused by Heronite: run the check after edits. |
| `extension/main.js` | `onCommand` (opens the surface), `onSurface` (the wizard: state machine, frames, import, recovery). |
| `extension/lib/core.js` | Pure, host-free logic. Anything testable without Heronite belongs here. |
| `devtools/src/main.rs` | `hci-devtools check / pack / version / index`, calling `heronite_ext::devtools`. |
| `devtools/tests/e2e.rs` | End-to-end tests in Heronite's real runtime with a fake library. |
| `tests/core.test.mjs` | Node unit tests of `lib/core.js`. |
| `.github/workflows/ci.yml`, `release.yml` | CI on every push/PR; release on `v*` tags. |

## Heronite rules that shape the code

- **Turn budget**: a surface's JS may run 50 ms between `await`s; a whole wizard step 120 s, host calls
  included. Long work is host calls (not counted per turn). The scan runs after the first frame through a
  `schedule` effect so the wizard opens at once.
- **Gestures**: `files.moveDir`, `files.trash`, `games.addLocal`, `app.*`, `ui.openSurface` need a user
  click in *this* request (timers and effect answers carry none). The whole import therefore runs in the
  Finish click's request.
- **The pending import**: written to storage before `files.moveDir`, cleared once the game is added. A
  cross-drive move that outlives the 120 s step is finished on the next open (`checkPending`). Heronite copies
  across drives into `.heronite-move-<name>.staging` beside the target; its presence means "still moving".
- **HUI text**: control/invisible characters make Heronite refuse the whole frame. Pass every file-system
  string through `core.displayText` before it reaches a frame; respect the length caps (titles 120, badges 40).
- **Text fields**: Heronite writes a frame's `value` back into a field when it differs from what the field last
  sent. So answer every field change with a frame whose `value` is exactly what was typed (`core.inputText`,
  not `displayText`, which trims). Never answer with `{ state }` only: the old frame's value would come back.
- **Effects** use snake_case fields (`pick_id`, `on_result`, `delay_ms`, `game_key`).
- The library reloads after `games.addLocal`; `waitForGame` polls `games.get` before opening the editor or
  fetching metadata.

## Conventions

- **Non-destructive by default:** leftovers go to the trash (`files.trash`), never a permanent delete, and an
  existing destination folder is never overwritten. Preserve both guarantees.
- Comments explain *why*. Match the density and tone of the existing files.
- User-facing text: plain, short sentences.

## Building, testing & releasing

```sh
npm test                                                   # lib/core.js unit tests
cargo run --manifest-path devtools/Cargo.toml -- check extension
cargo test --manifest-path devtools/Cargo.toml             # end to end (installs heronite-ext-host once)
cargo run --manifest-path devtools/Cargo.toml -- pack extension dist
```

Bumping the pinned Heronite commit: change `rev` in `devtools/Cargo.toml` **and** `HERONITE_REV` in
`devtools/tests/e2e.rs` (a test checks they agree), copy Heronite's `Cargo.lock` over `devtools/Cargo.lock` if
dependencies drifted, and run the e2e tests.

Release: raise `version` in `extension/extension.toml`, add a `CHANGELOG.md` entry, push tag `v<version>`
(`v1.0` == `1.0.0`; the workflow refuses a mismatch). It publishes the `.heronite-ext`, `SHA256SUMS` and the
`index.json` extension list users subscribe to.

## Working agreements

- Keep `README.md` (users), `extension/README.md` (Heronite's store page) and this file in sync with
  behaviour changes.
- Update `progress.md` and `CHANGELOG.md` when you complete meaningful work.
- Add an e2e test for any change to the import, move or cleanup path, and a unit test for `lib/core.js`.
