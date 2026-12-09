# Heronite Custom Importer

A [Heronite](https://github.com/RafaelGoulartB/Heronite) extension that turns a downloaded game folder into
a ready-to-play library entry in a few clicks. It is the Heronite sister of
[Playnite Custom Importer](https://github.com/TIGamingTV/PlayniteCustomImporter).

Downloaded a game as a folder (from an archive, a store, a backup drive…) and want it in your library
**without** moving files by hand, creating the entry, pointing it at the program and cleaning up the
leftovers? Open **Import downloaded game…** and follow three steps.

---

## Table of contents

- [What you get](#what-you-get)
- [Requirements](#requirements)
- [Install](#install)
- [First-time setup](#first-time-setup)
- [How to import a game](#how-to-import-a-game)
- [Settings reference](#settings-reference)
- [FAQ & troubleshooting](#faq--troubleshooting)
- [For developers](#for-developers)

---

## What you get

An **Import downloaded game…** entry in Heronite's Add-game menu (also in the ☰ menu as **Import game**, and
in the command palette) that opens a 3-step wizard. When you finish it, the extension has:

- ✅ **Moved** the real game folder into a storage location you choose, with a progress bar (even a big
  copy to another drive has no time limit)
- ✅ **Cleaned up** the leftover download (sent to the trash, so it's recoverable)
- ✅ **Added the game** to your library, installed, starting the program you picked
- ✅ **Cleaned the game's name** (strips scene/repacker tags and versions so metadata matches)
- ✅ **Fetched its artwork and details** automatically (or opened the metadata editor, if you prefer)

Along the way it shows how much room each storage location has left and how big the game is, lets you
**browse for a game's program** anywhere when it is not in your downloads folder, and refuses to import a
download that a game of your library already runs from.

It works on Windows (`.exe` games) and Linux (`.exe` games run through Wine/Proton, and native games
started by an ELF binary or a `start.sh`-style script).

## Requirements

**Heronite 2.2.0 or newer.** This version uses extension features that arrived in Heronite 2.2.0 (moves with
progress, free space, browsing for a program, the library check, the "Use Downloads" button).

On Heronite 2.1, stay on Custom Importer
[1.1.0](https://github.com/TIGamingTV/HeroniteCustomImporter/releases/tag/v1.1.0): Heronite 2.1 cannot
install 1.2.0. Heronite 2.0.0 and older cannot install extensions at all.

---

## Install

### Option 1: add the extension list (recommended, gets updates)

1. In Heronite, open **☰ → Add-ons → Extensions → Lists…**.
2. Add this address:
   ```
   https://github.com/TIGamingTV/HeroniteCustomImporter/releases/latest/download/index.json
   ```
3. **Custom Importer** shows up in the Extensions store. Click **Install**, review what it can access, and
   confirm.

Every new release updates that list, so Heronite offers new versions as updates.

### Option 2: install the package file

1. Download `custom-importer-<version>.heronite-ext` from the [**Releases** page](../../releases).
2. In Heronite, open **☰ → Add-ons → Extensions** and choose **Install from file…**.
3. Pick the downloaded file, review what it can access, and confirm.

---

## First-time setup

Nothing is required: the first import asks for your downloads folder and lets you pick a storage folder.
To have everything ready, open **Settings → Extensions → Custom Importer**:

1. **Downloads folder**: choose where your games download to, or click **Use Downloads** to pick your
   Downloads folder in one click.
2. **Storage locations**: add one or more, each a name (e.g. `Games SSD`) and the folder you keep games in.

Heronite never gives an extension a path you did not pick: these folders are the only ones it can see.

---

## How to import a game

Open **Add game → Import downloaded game…** and follow the three steps:

| Step | What you do |
|------|-------------|
| **1. Download** | The wizard lists the folders of your downloads folder that contain a program, newest first. Pick the game's folder and click **Next**. *(Use "Change folder…" to look elsewhere, or "Browse for the program…" to pick the game's program anywhere.)* |
| **2. Program** | Pick the program that starts the game. Installers, uninstallers and redistributables are filtered out, and each program is shown with its path inside the download so a nested launcher is easy to spot. Check the game's name (already cleaned up) and click **Next**. |
| **3. Storage** | Pick one of your storage locations (or **Use another folder…**). Each one shows its free space, and a summary shows the game's size, exactly what will move and what goes to the trash. Click **Finish**. |

**What happens on import:** only the folder that actually contains the program is *moved* into your storage
location, with a progress bar. When it is there, click **Add to library**: any leftover wrapper (readme
files, other folders) goes to the **trash**, the game is added to your library, installed, starting that
program (in the program's folder), and Heronite fetches its artwork and details.

> 💡 Why the extra click? Heronite lets an extension add a game or use the trash only right after you click
> something, and a move can end minutes after your last click.

**Browse for the program…** picks a program anywhere (another drive, a folder outside Downloads). Heronite
then shares the folder that program is in, and that whole folder is moved; nothing goes to the trash. The
folder is named after the game, since Heronite does not tell the extension its name. The program must be in a
folder of its own: one right in Downloads, your home folder or the top of a drive is refused.

> 💡 A download that a game of your library already runs from (you added it by hand from Downloads, say) is
> marked **In library** and is not imported again: moving it would break that game.

> 💡 A storage location that already has a folder with the same name is never overwritten: the import stops
> and tells you.

---

## Settings reference

Found under **Settings → Extensions → Custom Importer**:

| Setting | What it does |
|---------|--------------|
| **Downloads folder** | Where the wizard looks for games. **Use Downloads** picks your Downloads folder in one click. Empty = it asks the first time. |
| **Storage locations** | The named `Name → Folder` destinations offered in step 3. |
| **After importing** | *Fetch the game's artwork and details* (default), *Open the metadata editor*, or *Nothing*. |
| **Game folder's name** | *Keep the downloaded folder's name* (default, as the Playnite version does) or *Use the game's name*. |

---

## FAQ & troubleshooting

**The menu entry doesn't appear.**
Check that your Heronite has extension support (see [Requirements](#requirements)) and that Custom Importer
is turned on in **☰ → Add-ons → Extensions**.

**My download isn't listed in step 1.**
Only folders that contain a program (up to six folders deep) are listed. If yours is elsewhere, use
**Change folder…** or **Browse for the program…** in step 1.

**Where did my leftover download files go?**
To the **trash** (Recycle Bin on Windows). Nothing is permanently deleted, so you can restore anything you
still need. If the program was right inside the download folder, the whole folder is moved and nothing goes to
the trash. If a drive has no trash (some network drives), the leftovers stay where they were and the importer
tells you.

**The import said an import "did not finish".**
The wizard was closed before **Add to library** was clicked (moving a big game to another drive copies every
file, and the move goes on when the window is closed). Open the importer again and click **Add it now** to add
the game. While the copy is still going on, it says so; click **Check again** later.

**A storage location says "Too full".**
The game is bigger than the free space left there. A move on the same drive needs no room, so you can still
try; a move to another drive stops for lack of room and leaves everything as it was.

**Why a "Sensitive access" badge?**
Heronite marks moving folders, sending things to the trash and adding games to the library as sensitive.
Those are exactly what an importer does, and only inside the folders you pick (and, when you browse for a
program, the folder that program is in).

---

## For developers

The extension is plain JavaScript (Heronite runs extensions in a sandboxed QuickJS process; native code
cannot be installed). The tooling around it is Rust and Node.

### Layout

| Path | Purpose |
|------|---------|
| `extension/` | **The extension itself**, exactly what gets packed. |
| `extension/extension.toml` | Manifest: permissions, menu entries, settings. |
| `extension/main.js` | Handlers (`onCommand`, `onSurface`), the 3-step wizard, the import. |
| `extension/lib/core.js` | Pure logic: name cleaning, program ranking, what moves and what goes to the trash. |
| `devtools/` | Rust: `hci-devtools` (check/pack/index with Heronite's own code) and end-to-end tests. |
| `tests/core.test.mjs` | Unit tests of `lib/core.js` (Node's test runner). |
| `art/icon.svg` | Source of `extension/icon.png`. |
| `.github/workflows/` | CI (tests, check, pack) and release (on `v*` tags). |

### Run it in Heronite

```sh
heronite-rs ext check extension      # read it exactly as an install does
heronite-rs --ext-dev extension      # run it from the folder, reloaded on save
```

### Test

```sh
npm test                                         # unit tests of lib/core.js (Node 20+)
cargo test --manifest-path devtools/Cargo.toml   # end to end, in Heronite's real sandbox
```

The end-to-end tests load the extension with Heronite's own extension manager and broker (pinned to a
Heronite commit in `devtools/Cargo.toml`), run `main.js` in the real `heronite-ext-host` process, and drive
the wizard the way Heronite's window does, on real folders: moves (also across file systems, with their
progress), browsing for a program, the library check, free space and sizes, the trash, refusals, the recovery
of an unfinished import, and that nothing moves or is added without a user's click. The first run installs
`heronite-ext-host` into `devtools/target/` (or set `HERONITE_EXT_HOST` to one).

### Pack

```sh
cargo run --manifest-path devtools/Cargo.toml -- pack extension dist
# dist/custom-importer-<version>.heronite-ext, byte for byte what `heronite-rs ext pack` writes
```

### Release

Raise `version` in `extension/extension.toml`, add a `CHANGELOG.md` entry, commit, and push a tag `v<version>`
(`v1.0` stands for `1.0.0`). The release workflow tests, packs, and publishes the `.heronite-ext`, its
`SHA256SUMS` and the `index.json` extension list.

---

## License

MIT. See [LICENSE](LICENSE).
