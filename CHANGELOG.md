# Changelog

All notable changes to Heronite Custom Importer. Versions follow the `version` in
`extension/extension.toml`; tags are `v<version>` (`v1.0` is `1.0.0`).

## 1.2.0 (2026-12-13)

Needs **Heronite 2.2.0** or newer, which brings the extension features asked for in
[Heronite#515](https://github.com/RafaelGoulartB/Heronite/issues/515). On Heronite 2.1, stay on 1.1.0.

- **Moves with progress, and no time limit.** The game's folder is moved by Heronite in the background, with a
  progress bar (counting, copying with bytes and files, checking, removing). A large copy to another drive no
  longer runs into the two-minute limit of a wizard step. Once the game is in place, **Add to library** adds
  it, sends the leftovers to the trash and fetches its details (Heronite allows those only right after a
  click). Closing the wizard during the move is fine: the next time it opens it offers to finish the import.
- **Free space.** Each storage location shows how much room it has left, the summary shows the game's size,
  and a location that is too full says so.
- **Browse for the program…** in steps 1 and 2: pick a game's program anywhere. Its whole folder is moved
  (named after the game), and nothing goes to the trash.
- **Already in your library.** A download that a game of your library runs from is marked "In library" and
  is not imported again, since moving it would break that game.
- **"Use Downloads"** beside the Downloads folder setting picks your Downloads folder in one click.
- Programs are looked for deeper: six folders deep when scanning downloads, eight (and up to 1,000
  programs) in the download you pick.
- An imported game starts in its program's folder (its working directory), as with Playnite's "add an .exe".
- One import at a time: while one is still moving or waiting to be added, another one is not started.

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
