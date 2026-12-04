# Changelog

All notable changes to Heronite Custom Importer. Versions follow the `version` in
`extension/extension.toml`; tags are `v<version>` (`v1.0` is `1.0.0`).

## 1.1.0 (2026-12-04)

- Fixed: the game's name could not be edited. What you typed in **Name in your library** was put back to
  the suggested name a moment later.

## 1.0.0 (2026-12-03)

First release: the Heronite port of PlayniteCustomImporter.

- **Import downloaded game…** in the Add-game menu, the ☰ menu (**Import game**) and the command palette.
- A 3-step wizard: pick the download, pick the program and check the name, pick the storage location.
- Moves only the folder that holds the program; what is left of the download goes to the trash.
- Adds the game installed, starting the chosen program, with a name cleaned of release tags and versions.
- Fetches the game's artwork and details afterwards (or opens the metadata editor, or nothing).
- Moves across drives, and finishes an import whose move took longer than a wizard step may take.
- Never overwrites an existing folder in a storage location.
- Settings: downloads folder, named storage locations, after-import action, folder naming.
- Windows and Linux.
