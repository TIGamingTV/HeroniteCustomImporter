# Progress

A running log of what's built, what's in flight, and what's next for **Heronite Custom Importer**.

_Last updated: 2026-12-04_

## Status: 1.1 released

The extension works end to end on Heronite's extension runtime (tested against Heronite `main` at
`45656da`, the first commits with general extensions).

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

## Differences from the Playnite version

- No free-space display: Heronite does not give extensions drive information.
- "Browse for another .exe" outside the download is gone: an extension may only touch folders the user
  granted, and a program outside the download could not be moved with it.
- Duplicate protection is by destination: the download is moved, so the same `.exe` cannot be imported twice,
  and an existing folder of the same name is never overwritten.

## Next

- [ ] Submit to Heronite's own list ([heronite-addons](https://github.com/RafaelGoulartB/heronite-addons)) once
      it carries extensions.
- [ ] Bump the pinned Heronite commit to the first release with extension support.
- [ ] Optional: import several downloads in one go.
