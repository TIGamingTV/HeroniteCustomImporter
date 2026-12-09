# Progress

A running log of what's built, what's in flight, and what's next for **Heronite Custom Importer**.

_Last updated: 2026-12-09_

## Status: 1.2 ready, waiting for Heronite 2.2.0

1.2.0 uses the extension API added for [Heronite#515](https://github.com/RafaelGoulartB/Heronite/issues/515)
(Heronite PRs #530 and #532). It is tested end to end against Heronite `main` at `0bb0156` and is released
together with Heronite 2.2.0. 1.1.0 stays the version for Heronite 2.1.

## Done

- [x] Port of PlayniteCustomImporter's behaviour to a Heronite general extension (JS, sandboxed).
- [x] Entry points: Add-game menu, ☰ menu, command palette.
- [x] 3-step wizard (Download → Program → Storage) with a summary of what moves and what goes to the trash.
- [x] Downloads-folder scan listing only folders that hold a program, newest first; "Change folder…"
      remembered; configurable in Settings.
- [x] Program discovery through Heronite's `files.findPrograms` (Windows `.exe` and Linux binaries/scripts),
      installers and redistributables left out, nested paths shown.
- [x] Moves **only the real game folder**; the leftover wrapper goes to the trash (never deleted for good).
- [x] Cross-drive moves (Heronite's copy-verify-remove), with recovery of an import whose move outlived the
      wizard step.
- [x] Game added installed, starting the chosen program; name cleaned of scene tags and versions (improved
      over the Playnite version: dotted versions and build numbers are removed too).
- [x] After import: fetch metadata (default), open the metadata editor, or nothing.
- [x] Refuses to overwrite an existing folder in the storage location.
- [x] Settings: downloads folder, storage locations (named list), after-import action, folder naming.
- [x] Tooling: Rust `hci-devtools` (check/pack/index with Heronite's own code), e2e tests in the real
      sandbox, Node unit tests, CI and release workflows publishing an extension list (`index.json`).

- [x] Fix: the name field reset what was typed. Heronite writes a frame's `value` that differs from what
      was last sent back into a text field, so every change is answered with a frame whose field holds
      exactly what was typed (`core.inputText`, no trimming).

### 1.2 (Heronite 2.2 API)

- [x] The move is Heronite's `moveDir` effect: progress bar, no 120 s limit, no failure counted. Its last
      message carries no gesture, so an "Add to library" click finishes the import (`games.addLocal`,
      `files.trash`, `app.fetchMetadata` need one). A move Heronite dropped (Finish without a click) is
      noticed by a `moveCheck` timer and undone.
- [x] Recovery knows Heronite 2.2's tagged journal/staging names (`.heronite-move-<name>.<tag>.journal`);
      one import at a time while one is pending.
- [x] Free space per storage location (`files.space`), the game's size (`files.list`, walked past its
      6-level/5,000-entry cap), "Too full" warning.
- [x] "Browse for the program…": a `grant = "parent"` file pick; the granted folder moves whole
      (`srcRel: ""`), and Heronite revokes the handle afterwards.
- [x] Library check (`games.findByPath`): downloads a library game runs from are marked and refused.
- [x] `default = "downloads"` on the Downloads folder setting; `findPrograms` depth 6 (scan) / 8 (program
      list, max 1,000); `workDir` on `games.addLocal`.

## Differences from the Playnite version

- One more click after the move ("Add to library"): Heronite allows adding a game and the trash only right
  after a click, and the move's end is not one.
- A program found with "Browse for the program…" moves its whole folder, which is named after the game:
  Heronite tells an extension the program's name but not its folder's.
- Duplicate protection is by folder: a download a library game runs from is refused, and an existing folder
  of the same name in a storage location is never overwritten.

## Next

- [ ] Submit to Heronite's own list ([heronite-addons](https://github.com/RafaelGoulartB/heronite-addons)) once
      it carries extensions.
- [ ] When Heronite 2.2.0 is out: pin `devtools` to its tag (or the release commit) instead of `0bb0156`,
      merge, and tag `v1.2.0`.
- [ ] Ask Heronite for a way to finish an import without the extra click (a `moveDir` result that may add
      the game), and for the granted folder's name in a `grant = "parent"` pick's answer.
- [ ] Optional: import several downloads in one go.
