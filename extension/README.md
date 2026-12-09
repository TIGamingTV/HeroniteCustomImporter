# Custom Importer

Turns a downloaded game folder into a ready-to-play Heronite game in three
steps. No more moving folders by hand, adding the game, pointing it at its
program and cleaning up what is left.

Open it from the Add-game menu ("Import downloaded game…"), the ☰ menu
("Import game") or the command palette.

1. **Download**: pick the game's folder. The importer lists the folders of
   your downloads folder that hold a program (a Windows `.exe`, or a Linux
   game's launcher), newest first. "Browse for the program…" picks a game's
   program anywhere else.
2. **Program**: pick the program that starts the game, and check its name.
   Release-group tags and version numbers are already taken out
   (`Hollow.Knight.v1.5.78-GOG` becomes `Hollow Knight`), so Heronite finds
   its artwork and details.
3. **Storage**: pick where the game goes (each location shows its free
   space, and the summary the game's size), and Finish.

The importer then:

- **moves** the folder that holds the program into the storage location,
  showing how far it is (only that folder: a download that wraps the game in
  another folder with readme files and such leaves that wrapper behind);

and, when you click **Add to library** (Heronite lets an extension add a game
only right after a click):

- sends **what is left of the download to the trash**, so you can still get
  it back (nothing is ever deleted for good);
- **adds the game** to your library, installed, starting that program;
- **fetches its artwork and details** (or opens the metadata editor, as you
  choose).

A download whose program sits right in its folder is moved whole, and
nothing goes to the trash. So is the folder of a program you browsed to; it
is named after the game.

## Settings

| Setting | What it does |
| --- | --- |
| Downloads folder | Where the importer looks for games. "Use Downloads" picks your Downloads folder in one click. Empty: it asks the first time. "Change folder…" in the wizard looks elsewhere, and is remembered. |
| Storage locations | Named folders games can go to (a "Games SSD", a "Games HDD"). "Use another folder…" in the wizard adds one there and then. |
| After importing | Fetch the game's artwork and details (default), open the metadata editor, or nothing. |
| Game folder's name | Keep the downloaded folder's name (default), or name it after the game. |

## Good to know

- A folder with the same name already in the storage location is never
  overwritten: the import stops and says so.
- A download a game of your library already runs from is marked "In library"
  and not imported again (moving it would break that game).
- Moving to another drive copies every file and can take a few minutes for a
  large game, with no time limit. Close the wizard during the move and the
  game still arrives; the next time you open the importer it offers to
  finish adding it.
- Needs Heronite 2.2.0 or newer.
- It reads only the folders you choose, and uses no network.

## What it can access

- **The downloads folder you choose**: to find games, and to send what is
  left of a download to the trash.
- **The storage locations you choose**: to move games into them.
- **The folder of a program you browse to**: to move it, whole, into a
  storage location.
- **Your library**: to add the game, to see it arrive before opening its
  details, and to tell whether a game of yours already runs from a
  download. It reads no play time, notes or paths.
