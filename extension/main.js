// Custom Importer: turns a downloaded game folder into a ready-to-play
// Heronite game in three steps.
//
//   1. Download  pick the game's folder among the downloads folder's folders
//                that hold a program, or browse to the game's program
//                anywhere ("Browse for the program…").
//   2. Program   pick the program that starts it, and the game's name.
//   3. Storage   pick where it goes (with each location's free space).
//                Finish moves the folder that holds the program there, with
//                its progress shown. One more click then adds the game,
//                sends what is left of the download to the trash, and
//                fetches its details.
//
// Heronite never hands an extension a path: the downloads folder, the
// storage locations and a browsed program's folder are folders the user
// granted (handles), and every file operation is relative to one of them
// (lib/core.js).
//
// The move is Heronite's `moveDir` effect: it runs outside the script, with
// no time limit, and tells the wizard how far it is. Its last message comes
// without a user's click, and adding a game, the trash and fetching metadata
// need one, hence the "Add to library" click once the game is in place.
// The import is written down before the move ("pending" in storage) and
// crossed off once the game is added, so an import whose wizard was closed
// during the move is finished the next time the wizard opens.

import * as core from "./lib/core.js";

const SURFACE = "import";
const COMMAND = "import-game";

/** Folders of the downloads folder looked into, newest first. */
const MAX_FOLDERS = 200;
/** How deep inside a download the scan looks for a program. */
const SCAN_DEPTH = 6;
/** How deep, and how many, programs are looked for in the picked download (Heronite's most). */
const PROGRAM_DEPTH = 8;
const PROGRAM_RESULTS = 1000;
/** Programs offered for one game. */
const MAX_PROGRAMS = 200;
/** Folders picked in the wizard (not in Settings) remembered as storage locations. */
const MAX_PICKED_LOCATIONS = 8;
/** How long to wait for the library to show a game just added. */
const WAIT_FOR_GAME_MS = 10_000;
/** Measuring a game: Heronite lists at most 6 levels and 5,000 entries per call. */
const SIZE_DEPTH = 6;
const LIST_CAP = 5000;
const MAX_SIZE_CALLS = 2000;
/**
 * When a move that never reported anything is looked at. Heronite starts a
 * move right after the answer that asks for it (and reports or finishes a
 * rename at once), unless the answer was not to a click: then it drops it.
 */
const MOVE_CHECK_MS = 5000;

const AFTER_IMPORT = new Set(["fetch", "editor", "nothing"]);
const FOLDER_NAMES = new Set(["keep", "title"]);
/** What the wizard still answers while a move is under way. */
const DURING_MOVE = new Set(["moveProgress", "moveDone", "moveCheck", "addToLibrary", "wizard"]);

const STEPS = [
  { id: "download", title: "Download" },
  { id: "program", title: "Program" },
  { id: "storage", title: "Storage" },
];

// ---------------------------------------------------------------------------
// Handlers.

// The command palette's entry, the ☰ menu's row and the Add-game menu's row.
export async function onCommand({ command }, ctx) {
  if (command === COMMAND) await ctx.call("ui.openSurface", { surface: SURFACE });
  return { ok: true };
}

export async function onSurface({ surface, phase, state, msg }, ctx) {
  if (surface !== SURFACE) return { effects: [{ effect: "close" }] };
  const s = state && typeof state === "object" && Array.isArray(state.folders) ? { ...state } : null;
  try {
    if (phase === "open" || !s) return await open(ctx);
    return await update(s, msg ?? {}, ctx);
  } catch (e) {
    await log(ctx, "error", `surface ${phase}: ${core.errorText(e)}`);
    const shown = s ?? initialState();
    return frame({ ...shown, scanning: false, note: danger(`Something went wrong: ${core.errorText(e)}`) });
  }
}

// ---------------------------------------------------------------------------
// The wizard's state and what changes it.

function initialState() {
  return {
    step: 0,
    scanning: false,
    source: null,
    sourceSetting: "",
    folders: [],
    folder: -1,
    programs: [],
    programsOf: null,
    program: -1,
    title: "",
    titleSuggested: "",
    locations: [],
    location: -1,
    size: null,
    after: "fetch",
    folderMode: "keep",
    pending: null,
    move: null,
    note: null,
  };
}

async function open(ctx) {
  const s = initialState();
  await loadSettings(s, ctx);
  await checkPending(s, ctx);
  if (!s.source) return frame(s);
  return scanSoon(s);
}

async function update(s, msg, ctx) {
  const action = typeof msg.action === "string" ? msg.action : "";
  const [verb, arg] = action.split(":");
  // While a move is under way the wizard shows only it: the folder, the
  // program and the location it was started with must stay as they are.
  if (s.move && !DURING_MOVE.has(verb)) return frame(s);
  // The name field's text comes with every click made while it is shown.
  if (s.step === 1 && typeof msg.values?.title === "string") s.title = core.inputText(msg.values.title);

  switch (verb) {
    case "scan":
      await scan(s, ctx);
      return frame(s);
    case "rescan":
      s.note = null;
      return scanSoon({ ...s, step: 0 });
    case "chooseSource":
      return { effects: [{ effect: "pickFolder", pick_id: "source", on_result: "sourcePicked" }] };
    case "sourcePicked":
      return await sourcePicked(s, msg, ctx);
    case "browseProgram":
      // With a frame: on the Program step it keeps the name being typed.
      return { ...frame({ ...s, note: null }), effects: [{ effect: "pickFile", pick_id: "program", on_result: "programPicked" }] };
    case "programPicked":
      return await programPicked(s, msg, ctx);
    case "folder":
      return frame(selectFolder(s, index(arg, s.folders)));
    case "program":
      return frame(selectProgram(s, index(arg, s.programs)));
    case "titleChanged":
    case "title":
      // The step is drawn again with the field holding exactly what was
      // typed. An answer without a frame would leave the old frame's value
      // on screen, and Heronite would put that back into the field. ("title"
      // is what Heronite sends for the field if `onChange` is ever missing.)
      if (typeof msg.value === "string") s.title = core.inputText(msg.value);
      return frame(s);
    case "location":
      return frame({ ...s, location: index(arg, s.locations), note: null });
    case "addLocation":
      return { effects: [{ effect: "pickFolder", pick_id: "storage", on_result: "locationPicked" }] };
    case "locationPicked":
      return await locationPicked(s, msg, ctx);
    case "wizard":
      return await wizard(s, arg, msg, ctx);
    case "moveProgress":
      return moveProgress(s, msg);
    case "moveDone":
      return await moveDone(s, msg, ctx);
    case "moveCheck":
      return await moveCheck(s, action.slice("moveCheck:".length), ctx);
    case "addToLibrary":
      return await addToLibrary(s, ctx);
    case "checkPending":
      s.note = null;
      await checkPending(s, ctx);
      return frame(s);
    case "finishPending":
      return await finishPending(s, ctx);
    case "forgetPending":
      await ctx.call("storage.delete", { key: "pending" });
      return frame({ ...s, pending: null, note: null });
    default:
      // Something this version does not know (a tab, a future control):
      // the wizard stays as it is.
      return {};
  }
}

async function wizard(s, move, msg, ctx) {
  if (s.move) {
    // Finish once the game is in place is "Add to library"; anything else
    // waits for the move.
    if (move === "finish" && s.move.status === "moved") return await addToLibrary(s, ctx);
    return frame(s);
  }
  s.note = null;
  if (move === "back") {
    const to = Number.isInteger(msg.step) ? msg.step : s.step - 1;
    s.step = Math.max(0, Math.min(STEPS.length - 1, to));
    return frame(s);
  }
  if (move === "next") {
    if (s.step === 0) {
      const folder = s.folders[s.folder];
      if (!folder) return frame({ ...s, note: warning("Pick the folder of the game you downloaded.") });
      const owner = await libraryGameIn(ctx, folder.handle, folder.rel);
      if (owner) return frame({ ...s, note: danger(inLibraryText(owner)) });
      await loadPrograms(s, ctx);
      s.step = 1;
      return frame(s);
    }
    if (s.step === 1) {
      if (!s.programs[s.program]) return frame({ ...s, note: warning("Pick the program that starts the game.") });
      if (!core.displayText(s.title)) return frame({ ...s, note: warning("Give the game a name.") });
      await measureGame(s, ctx);
      await refreshSpace(s, ctx);
      s.step = 2;
      return frame(s);
    }
    return frame(s);
  }
  if (move === "finish") return await runImport(s, ctx);
  return {};
}

/** The wizard showing "Looking for games…", and a scan right after. */
function scanSoon(s) {
  const next = { ...s, scanning: true, folders: [], folder: -1, programs: [], program: -1, size: null };
  return { ...frame(next), effects: [{ effect: "schedule", delay_ms: 100, action: "scan" }] };
}

async function loadSettings(s, ctx) {
  const sourceSetting = asText(await setting(ctx, "source"));
  s.sourceSetting = sourceSetting;
  const after = asText(await setting(ctx, "afterImport"));
  s.after = AFTER_IMPORT.has(after) ? after : "fetch";
  const folderMode = asText(await setting(ctx, "folderName"));
  s.folderMode = FOLDER_NAMES.has(folderMode) ? folderMode : "keep";

  // The folder chosen in the wizard wins, until the setting changes.
  const last = await stored(ctx, "lastSource");
  if (last && typeof last.handle === "string" && last.handle && (last.basedOn ?? "") === sourceSetting) {
    s.source = { handle: last.handle, label: quoted(last.label) || "the folder you chose" };
  } else if (sourceSetting) {
    s.source = { handle: sourceSetting, label: "your downloads folder" };
  }

  const locations = [];
  const fromSettings = await setting(ctx, "storage");
  if (Array.isArray(fromSettings)) {
    fromSettings.forEach((rec, i) => {
      const handle = asText(rec?.path);
      if (!handle || locations.some((l) => l.handle === handle)) return;
      locations.push({ handle, name: core.displayText(rec?.name, 60) || `Storage ${i + 1}`, from: "settings" });
    });
  }
  const picked = await stored(ctx, "pickedLocations");
  if (Array.isArray(picked)) {
    for (const rec of picked) {
      const handle = asText(rec?.handle);
      if (!handle || locations.some((l) => l.handle === handle)) continue;
      locations.push({ handle, name: core.displayText(rec?.name, 60) || "Chosen folder", from: "picked" });
    }
  }
  s.locations = locations;
  const lastLocation = asText(await stored(ctx, "lastLocation"));
  const at = locations.findIndex((l) => l.handle === lastLocation);
  s.location = at >= 0 ? at : locations.length === 1 ? 0 : -1;
}

/** The folders of the downloads folder that hold a program, newest first. */
async function scan(s, ctx) {
  s.scanning = false;
  s.folders = [];
  s.folder = -1;
  s.programs = [];
  s.program = -1;
  s.size = null;
  if (!s.source) return;
  let entries;
  try {
    entries = await ctx.call("files.list", { handle: s.source.handle, rel: "", depth: 1, max: 2000 });
  } catch (e) {
    await log(ctx, "warn", `listing the downloads folder: ${core.errorText(e)}`);
    s.note = danger(`Heronite could not open ${s.source.label} (${core.errorText(e)}). Choose the folder again.`);
    return;
  }
  const dirs = (Array.isArray(entries) ? entries : [])
    .filter((e) => e?.kind === "dir" && typeof e.rel === "string" && !String(e.name).startsWith("."))
    .sort((a, b) => (b.modifiedAt ?? 0) - (a.modifiedAt ?? 0) || String(a.name).localeCompare(String(b.name)))
    .slice(0, MAX_FOLDERS);
  for (const dir of dirs) {
    let found;
    try {
      found = await ctx.call("files.findPrograms", { handle: s.source.handle, rel: dir.rel, depth: SCAN_DEPTH });
    } catch (e) {
      await log(ctx, "debug", `skipping ${dir.rel}: ${core.errorText(e)}`);
      continue;
    }
    const programs = core.rankPrograms(found);
    if (programs.length === 0) continue;
    const first = programs[0];
    const owner = await libraryGameIn(ctx, s.source.handle, dir.rel);
    s.folders.push({
      handle: s.source.handle,
      rel: dir.rel,
      name: core.displayText(dir.name, 100) || "(folder)",
      count: programs.length,
      sample: core.displayText(core.relativeTo(dir.rel, first.rel) ?? first.name, 100),
      inLibrary: owner ? owner.title : null,
    });
  }
  if (s.folders.length > 0) s.folder = 0;
}

async function loadPrograms(s, ctx, preferred) {
  const folder = s.folders[s.folder];
  let found = [];
  try {
    found = await ctx.call("files.findPrograms", { handle: folder.handle, rel: folder.rel, depth: PROGRAM_DEPTH, max: PROGRAM_RESULTS });
  } catch (e) {
    s.note = danger(`Heronite could not look inside "${folder.name}" (${core.errorText(e)}).`);
  }
  // Back on the folder of last time: the program and name picked for it stay.
  const of = `${folder.handle}|${folder.rel}`;
  const sameFolder = s.programsOf === of;
  const previous = preferred?.rel ?? (sameFolder ? s.programs[s.program]?.rel : undefined);
  s.programs = core
    .rankPrograms(found)
    .slice(0, MAX_PROGRAMS)
    .map((p) => ({ rel: p.rel, name: String(p.name ?? core.baseName(p.rel)), size: Number(p.size) || 0 }));
  // The program the user browsed to is offered even when Heronite would not
  // call it a program (a script without the executable bit, say).
  if (preferred && !s.programs.some((p) => p.rel === preferred.rel)) s.programs.unshift(preferred);
  s.programsOf = of;
  const at = previous === undefined ? -1 : s.programs.findIndex((p) => p.rel === previous);
  selectProgram(s, at >= 0 ? at : s.programs.length ? 0 : -1, sameFolder ? "follow" : "reset");
}

function selectFolder(s, i) {
  if (i < 0) return s;
  return { ...s, folder: i, note: null };
}

/**
 * Selects program `i`. The game's name follows the program ("follow") until
 * the user writes one of her own; "reset" (another folder) always takes the
 * new program's suggestion.
 */
function selectProgram(s, i, title = "follow") {
  s.program = i;
  s.note = null;
  const program = s.programs[i];
  if (!program) return s;
  const suggested = core.suggestTitle(program.rel);
  const typed = core.displayText(s.title);
  const edited = typed && typed !== s.titleSuggested;
  if (title === "reset" || !edited) s.title = suggested;
  s.titleSuggested = suggested;
  return s;
}

async function sourcePicked(s, msg, ctx) {
  if (msg.cancelled) return {};
  if (msg.error || typeof msg.handleId !== "string") {
    return frame({ ...s, note: danger(`That folder cannot be used: ${core.errorText(msg.error ?? "no folder")}`) });
  }
  const label = quoted(msg.display) || "the folder you chose";
  await ctx.call("storage.set", { key: "lastSource", value: { handle: msg.handleId, label: msg.display ?? "", basedOn: s.sourceSetting } });
  return scanSoon({ ...s, step: 0, source: { handle: msg.handleId, label }, note: null });
}

/**
 * "Browse for the program…": Heronite granted the folder the chosen program
 * is in (`grant = "parent"`), and `rel` is the program in it. That folder
 * becomes the download, to be moved whole, and the wizard goes on to the
 * Program step with the program picked.
 */
async function programPicked(s, msg, ctx) {
  if (msg.cancelled) return {};
  const rel = typeof msg.rel === "string" ? core.joinRel(msg.rel) : "";
  if (msg.error || typeof msg.handleId !== "string" || !rel) {
    return frame({
      ...s,
      note: danger(
        `That program cannot be used: ${core.errorText(msg.error ?? "no program")}. Heronite shares the whole folder a program is in, so the game must be in a folder of its own (not right in Downloads or your home folder).`,
      ),
    });
  }
  const program = core.displayText(msg.display, 80) || core.baseName(rel);
  const owner = await libraryGameIn(ctx, msg.handleId, "");
  if (owner) return frame({ ...s, note: danger(inLibraryText(owner)) });
  let size = 0;
  try {
    size = Number((await ctx.call("files.stat", { handle: msg.handleId, rel }))?.size) || 0;
  } catch {
    // Only shown beside the program.
  }
  // The same folder browsed to again replaces its entry.
  const folders = s.folders.filter((f) => !(f.whole && f.handle === msg.handleId));
  folders.unshift({
    handle: msg.handleId,
    rel: "",
    whole: true,
    name: core.displayText(`The folder of "${program}"`, 100),
    count: 1,
    sample: core.displayText(rel, 100),
    inLibrary: null,
  });
  const next = { ...s, folders, folder: 0, note: null, step: 1, size: null };
  await loadPrograms(next, ctx, { rel, name: core.baseName(rel), size });
  return frame(next);
}

async function locationPicked(s, msg, ctx) {
  if (msg.cancelled) return {};
  if (msg.error || typeof msg.handleId !== "string") {
    return frame({ ...s, note: danger(`That folder cannot be used: ${core.errorText(msg.error ?? "no folder")}`) });
  }
  const name = core.displayText(msg.display, 60) || "Chosen folder";
  const locations = [...s.locations];
  let at = locations.findIndex((l) => l.handle === msg.handleId);
  if (at < 0) {
    locations.push({ handle: msg.handleId, name, from: "picked" });
    at = locations.length - 1;
    const picked = (await stored(ctx, "pickedLocations")) ?? [];
    const kept = [{ handle: msg.handleId, name }, ...(Array.isArray(picked) ? picked : []).filter((p) => p?.handle !== msg.handleId)];
    await ctx.call("storage.set", { key: "pickedLocations", value: kept.slice(0, MAX_PICKED_LOCATIONS) });
  }
  const next = { ...s, locations, location: at, note: null };
  await refreshSpace(next, ctx);
  return frame(next);
}

/** What the import of the picked folder and program moves and keeps. */
function planOf(s) {
  const folder = s.folders[s.folder];
  const program = s.programs[s.program];
  if (!folder || !program) return null;
  return folder.whole ? core.planWhole(program.rel) : core.planImport(folder.rel, program.rel);
}

/** How big the game's folder is (`s.size`), measured once per folder. */
async function measureGame(s, ctx) {
  const folder = s.folders[s.folder];
  const plan = planOf(s);
  if (!folder || !plan) return;
  const of = `${folder.handle}|${plan.gameRel}`;
  if (s.size?.of === of) return;
  s.size = { of, ...(await folderSize(ctx, folder.handle, plan.gameRel)) };
}

/**
 * The bytes of the files under `(handle, rel)`. Heronite lists at most
 * SIZE_DEPTH levels and LIST_CAP entries a call: the folders at the last
 * level are listed next, and a listing that was cut is done again one level
 * at a time. `complete` is false when not everything could be listed.
 */
async function folderSize(ctx, handle, rel) {
  let bytes = 0;
  let complete = true;
  let calls = 0;
  const queue = [{ rel, depth: SIZE_DEPTH }];
  while (queue.length > 0) {
    if (calls >= MAX_SIZE_CALLS) return { bytes, complete: false };
    const at = queue.shift();
    calls += 1;
    let entries;
    try {
      entries = await ctx.call("files.list", { handle, rel: at.rel, depth: at.depth, max: LIST_CAP });
    } catch (e) {
      await log(ctx, "debug", `measuring ${at.rel || "the folder"}: ${core.errorText(e)}`);
      complete = false;
      continue;
    }
    const tally = core.tallyListing(entries, at.rel, at.depth, LIST_CAP);
    if (tally.capped && at.depth > 1) {
      queue.unshift({ rel: at.rel, depth: 1 });
      continue;
    }
    if (tally.capped) complete = false;
    bytes += tally.bytes;
    for (const dir of tally.deeper) queue.push({ rel: dir, depth: SIZE_DEPTH });
  }
  return { bytes, complete };
}

/** The free space of each storage location (`l.space`, null when Heronite cannot tell). */
async function refreshSpace(s, ctx) {
  const locations = [];
  for (const l of s.locations) {
    let space = null;
    try {
      const got = await ctx.call("files.space", { handle: l.handle });
      if (Number.isFinite(Number(got?.free))) space = { free: Number(got.free), total: Number(got.total) || 0 };
    } catch (e) {
      await log(ctx, "debug", `free space of ${l.name}: ${core.errorText(e)}`);
    }
    locations.push({ ...l, space });
  }
  s.locations = locations;
}

// ---------------------------------------------------------------------------
// The import.

/**
 * Finish: checks what can be checked, writes the import down, and asks
 * Heronite to move the game's folder (`moveDir`). The wizard then shows the
 * move until it is done.
 */
async function runImport(s, ctx) {
  const folder = s.folders[s.folder];
  const program = s.programs[s.program];
  const location = s.locations[s.location];
  if (!folder || !program) return frame({ ...s, step: 0, note: warning("Pick the game's folder and program first.") });
  if (!location) return frame({ ...s, note: warning("Pick where the game goes.") });
  const title = core.displayText(s.title, 120);
  if (!title) return frame({ ...s, step: 1, note: warning("Give the game a name.") });
  const plan = planOf(s);
  if (!plan) return frame({ ...s, step: 1, note: danger("That program is not inside the folder you picked.") });
  const destName = core.destinationName(plan.gameRel, title, s.folderMode);
  if (!destName) return frame({ ...s, note: danger("The game's folder has a name Heronite cannot use.") });

  // One import at a time: a second one would take the place of the first's record.
  await checkPending(s, ctx);
  if (s.pending) {
    return frame({ ...s, note: warning(`Finish or forget the import of "${s.pending.title}" first (below).`) });
  }
  // A game of the library in the download would stop working once it moves
  // (or goes to the trash with the rest).
  const owner = await libraryGameIn(ctx, folder.handle, folder.rel);
  if (owner) return frame({ ...s, note: danger(inLibraryText(owner)) });

  let taken;
  try {
    await ctx.call("files.stat", { handle: location.handle, rel: "" });
    taken = await exists(ctx, location.handle, destName);
  } catch (e) {
    return frame({ ...s, note: danger(`${location.name} cannot be opened (${core.errorText(e)}). Choose it again in Settings.`) });
  }
  if (taken) {
    return frame({
      ...s,
      note: danger(`${location.name} already has a folder named "${core.displayText(destName, 80)}". Rename or move it, or pick another storage location.`),
    });
  }

  const id = `import-${Date.now().toString(36)}`;
  const pending = {
    version: 2,
    id,
    title,
    srcHandle: folder.handle,
    gameRel: plan.gameRel,
    wrapperRel: plan.wrapperRel,
    destHandle: location.handle,
    destName,
    programInGame: plan.programInGame,
    locationName: location.name,
    whole: Boolean(folder.whole),
    startedAt: Date.now(),
  };
  await ctx.call("storage.set", { key: "pending", value: pending });
  s.move = { id, title, locationName: location.name, status: "moving", seen: false, phase: "", bytesDone: 0, bytesTotal: 0, filesDone: 0, filesTotal: 0 };
  return {
    ...frame(s),
    effects: [
      {
        effect: "moveDir",
        move_id: id,
        src_handle: pending.srcHandle,
        src_rel: pending.gameRel,
        dest_handle: pending.destHandle,
        dest_name: destName,
        on_progress: "moveProgress",
        on_done: "moveDone",
      },
      { effect: "schedule", delay_ms: MOVE_CHECK_MS, action: `moveCheck:${id}` },
    ],
  };
}

/** Heronite's report of the move under way: the bar moves on. */
function moveProgress(s, msg) {
  const m = s.move;
  if (!m || msg.moveId !== m.id || m.status !== "moving") return {};
  const n = (v) => Math.max(0, Number(v) || 0);
  s.move = {
    ...m,
    seen: true,
    phase: typeof msg.phase === "string" ? msg.phase : "",
    bytesDone: n(msg.bytesDone),
    bytesTotal: n(msg.bytesTotal),
    filesDone: n(msg.filesDone),
    filesTotal: n(msg.filesTotal),
  };
  return frame(s);
}

/** The move ended: the game is in place (one click adds it), or nothing changed. */
async function moveDone(s, msg, ctx) {
  const m = s.move;
  if (!m || msg.moveId !== m.id || m.status !== "moving") return {};
  const p = await stored(ctx, "pending");
  const ours = p && p.id === m.id;
  if (msg.ok !== true) {
    // A copy between drives that was put in place but whose source could
    // not be removed still put the whole game there: that import goes on.
    const inPlace = ours && (await exists(ctx, p.destHandle, core.joinRel(p.destName, p.programInGame)));
    if (!inPlace) {
      if (ours) await ctx.call("storage.delete", { key: "pending" });
      await log(ctx, "warn", `move failed: ${core.errorText(msg.error)}`);
      return frame({ ...s, move: null, note: danger(`The game could not be moved: ${core.errorText(msg.error)}. Nothing was changed.`) });
    }
    await log(ctx, "warn", `move reported "${core.errorText(msg.error)}" but the game is in place`);
  }
  s.move = { ...m, status: "moved", seen: true };
  return frame(s);
}

/**
 * A while after Finish, a move that has not said anything: if Heronite has
 * not begun it (nothing at the destination, no copy under way), it never
 * will (it carries out a move only for a click), and the import is undone.
 */
async function moveCheck(s, id, ctx) {
  const m = s.move;
  if (!m || m.id !== id || m.seen || m.status !== "moving") return {};
  const p = await stored(ctx, "pending");
  if (!p || p.id !== id) return {};
  if (await exists(ctx, p.destHandle, p.destName)) return {};
  if (await copyUnderWay(ctx, p)) return {};
  await ctx.call("storage.delete", { key: "pending" });
  await log(ctx, "warn", "the move did not start");
  return frame({ ...s, move: null, note: warning("The move did not start, and nothing was changed. Click Finish to try again.") });
}

/** "Add to library" (or Finish) once the game is in place: a click, as adding a game needs. */
async function addToLibrary(s, ctx) {
  if (s.move?.status !== "moved") return frame(s);
  const p = await stored(ctx, "pending");
  if (!p || p.id !== s.move.id) {
    return frame({ ...s, move: null, note: warning("That import has nothing left to finish.") });
  }
  return await completeImport(s, p, ctx);
}

/**
 * The game's folder is in its storage location: add the game, send what is
 * left of the download to the trash, and do what the settings say comes
 * after an import.
 */
async function completeImport(s, p, ctx) {
  let key;
  try {
    const added = await ctx.call("games.addLocal", {
      title: p.title,
      exePath: core.joinRel(p.destName, p.programInGame),
      workDir: core.workDirOf(p.destName, p.programInGame),
      handleId: p.destHandle,
    });
    key = typeof added?.key === "string" ? added.key : null;
  } catch (e) {
    await ctx.call("storage.delete", { key: "pending" });
    await log(ctx, "error", `adding the game: ${core.errorText(e)}`);
    return frame({
      ...s,
      pending: null,
      move: null,
      note: danger(
        `"${p.title}" was moved to ${p.locationName} (folder "${core.displayText(p.destName, 80)}") but could not be added to your library: ${core.errorText(e)}. Add it with Add game → Add manually.`,
      ),
    });
  }
  await ctx.call("storage.delete", { key: "pending" });
  await ctx.call("storage.set", { key: "lastLocation", value: p.destHandle });

  let leftovers = null;
  if (p.wrapperRel) {
    try {
      await ctx.call("files.trash", { handle: p.srcHandle, rel: p.wrapperRel });
      leftovers = "trashed";
    } catch (e) {
      leftovers = "kept";
      await log(ctx, "warn", `trashing ${p.wrapperRel}: ${core.errorText(e)}`);
    }
  }

  const listed = key ? await waitForGame(ctx, key) : false;
  const effects = [];
  let message = `Added "${p.title}" to your library.`;
  if (leftovers === "trashed") message += " The rest of the download went to the trash.";
  if (leftovers === "kept") message += ` The rest of the download ("${core.baseName(p.wrapperRel)}") could not go to the trash; delete it yourself.`;
  if (listed && s.after === "fetch") {
    try {
      await ctx.call("app.fetchMetadata", { key });
      message += " Its artwork and details are on the way.";
    } catch (e) {
      await log(ctx, "warn", `fetching metadata: ${core.errorText(e)}`);
    }
  }
  effects.push({ effect: "toast", message: core.displayText(message, 500), tone: leftovers === "kept" ? "warning" : "success" });
  effects.push({ effect: "close" });
  if (listed && s.after === "editor") effects.push({ effect: "openMetadataEditor", game_key: key });
  return { effects };
}

/** Whether the library lists game `key` yet (it reloads after a game is added). */
async function waitForGame(ctx, key) {
  const until = Date.now() + WAIT_FOR_GAME_MS;
  while (Date.now() < until) {
    try {
      if (await ctx.call("games.get", { key })) return true;
    } catch (e) {
      await log(ctx, "debug", `waiting for ${key}: ${core.errorText(e)}`);
    }
    await sleep(250);
  }
  return false;
}

/**
 * What became of an import written down before its move: its game in place
 * ("ready", to add now), still being copied ("moving"), or never moved
 * (forgotten).
 */
async function checkPending(s, ctx) {
  const p = await stored(ctx, "pending");
  const known = p && (p.version === 1 || p.version === 2) && typeof p.destHandle === "string" && typeof p.destName === "string";
  if (!known) {
    s.pending = null;
    if (p) await ctx.call("storage.delete", { key: "pending" });
    return;
  }
  const info = {
    title: core.displayText(p.title, 80),
    locationName: core.displayText(p.locationName, 60),
  };
  if (await exists(ctx, p.destHandle, core.joinRel(p.destName, p.programInGame))) {
    s.pending = { ...info, status: "ready" };
    return;
  }
  if (await copyUnderWay(ctx, p)) {
    s.pending = { ...info, status: "moving" };
    return;
  }
  s.pending = null;
  await ctx.call("storage.delete", { key: "pending" });
}

/**
 * Whether Heronite is still copying the pending import's game from another
 * drive: its journal and staging folder sit beside the target until the
 * copy is in place.
 */
async function copyUnderWay(ctx, p) {
  try {
    const entries = await ctx.call("files.list", { handle: p.destHandle, rel: "", depth: 1, max: LIST_CAP });
    return (Array.isArray(entries) ? entries : []).some((e) => core.isMoveLeftover(e?.name, p.destName));
  } catch {
    return false;
  }
}

async function finishPending(s, ctx) {
  s.note = null;
  await checkPending(s, ctx);
  if (s.pending?.status !== "ready") {
    return frame({ ...s, note: s.pending ? null : warning("That import has nothing left to finish.") });
  }
  const p = await stored(ctx, "pending");
  return await completeImport(s, p, ctx);
}

/**
 * A game of the library whose program or install folder is in
 * `(handle, rel)`: `{ key, title }`, or null (also when Heronite cannot tell).
 */
async function libraryGameIn(ctx, handle, rel) {
  let keys;
  try {
    keys = await ctx.call("games.findByPath", { handle, rel });
  } catch (e) {
    await log(ctx, "debug", `looking for games in ${rel || "the folder"}: ${core.errorText(e)}`);
    return null;
  }
  const key = Array.isArray(keys) ? keys.find((k) => typeof k === "string" && k) : null;
  if (!key) return null;
  let title = "";
  try {
    title = core.displayText((await ctx.call("games.get", { key }))?.title, 80);
  } catch {
    // Named without its title.
  }
  return { key, title: title || "A game" };
}

function inLibraryText(owner) {
  return `"${owner.title}" in your library already runs from this folder. Moving it would break that game, so it is not imported again.`;
}

// ---------------------------------------------------------------------------
// Frames.

function frame(s) {
  const steps = STEPS.map((step, i) => ({
    id: step.id,
    title: step.title,
    body: i === s.step ? BODIES[i](s) : [],
  }));
  return {
    surface: { kind: "wizard", title: "Import a downloaded game", currentStep: s.step, steps },
    state: s,
  };
}

const BODIES = [downloadStep, programStep, storageStep];

const BROWSE_BUTTON = { type: "button", label: "Browse for the program…", action: "browseProgram", icon: "file", variant: "ghost" };

function downloadStep(s) {
  const body = [...noteNodes(s), ...pendingNodes(s)];
  if (!s.source) {
    body.push(
      {
        type: "empty",
        icon: "folder-open",
        title: "Where do your games download to?",
        detail:
          "Choose the folder your downloads land in (often Downloads). Heronite remembers it. You can also set it in this extension's settings.",
        actionLabel: "Choose folder…",
        action: "chooseSource",
      },
      { type: "row", gap: "tight", children: [BROWSE_BUTTON] },
    );
    return body;
  }
  if (s.scanning) {
    body.push(
      { type: "text", text: `Looking for games in ${s.source.label}…`, tone: "muted" },
      { type: "progress", label: "Scanning", indeterminate: true },
    );
    return body;
  }
  body.push({
    type: "row",
    gap: "tight",
    wrap: true,
    children: [
      { type: "text", text: `Looking in ${s.source.label}`, tone: "muted" },
      { type: "button", label: "Change folder…", action: "chooseSource", icon: "folder-open", variant: "ghost" },
      { type: "button", label: "Scan again", action: "rescan", icon: "refresh", variant: "ghost" },
      BROWSE_BUTTON,
    ],
  });
  if (s.folders.length === 0) {
    body.push({
      type: "empty",
      icon: "search",
      title: "No games found here",
      detail:
        "Only folders with a program inside are listed (a Windows .exe, or a Linux game's launcher). If your game is somewhere else, choose that folder, or browse for its program.",
      actionLabel: "Choose folder…",
      action: "chooseSource",
    });
    return body;
  }
  body.push(
    { type: "text", text: "Pick the game you downloaded (newest first)." },
    {
      type: "list",
      items: s.folders.map((f, i) => ({
        id: `f${i}`,
        title: f.name,
        subtitle: core.displayText(folderSubtitle(f), 300),
        icon: i === s.folder ? "check-circle" : "folder",
        tone: i === s.folder ? "accent" : f.inLibrary ? "muted" : "neutral",
        ...(i === s.folder ? { badge: "Selected" } : f.inLibrary ? { badge: "In library" } : {}),
        action: `folder:${i}`,
      })),
    },
  );
  return body;
}

function folderSubtitle(f) {
  if (f.whole) return `Chosen with Browse · ${f.sample} · moved whole`;
  const programs = `${f.count} ${f.count === 1 ? "program" : "programs"} · ${f.sample}`;
  return f.inLibrary ? `Already in your library as "${f.inLibrary}" · ${programs}` : programs;
}

function programStep(s) {
  const body = noteNodes(s);
  const folder = s.folders[s.folder];
  if (!folder) return body;
  if (s.programs.length === 0) {
    body.push({
      type: "empty",
      icon: "search",
      title: "No programs in this folder",
      detail: "Go back and pick another folder, or browse for the game's program.",
      actionLabel: "Browse for the program…",
      action: "browseProgram",
    });
    return body;
  }
  body.push({
    type: "text",
    text: folder.whole
      ? "Pick the program that starts the game. The whole folder you browsed to is moved; nothing goes to the trash."
      : `Pick the program that starts the game. The folder it sits in is what gets kept; anything else in "${folder.name}" goes to the trash.`,
  });
  body.push({
    type: "list",
    items: s.programs.map((p, i) => ({
      id: `p${i}`,
      title: core.displayText(folder.whole ? p.rel : (core.relativeTo(folder.rel, p.rel) ?? p.name), 120),
      subtitle: [i === 0 ? "Suggested" : "", core.formatSize(p.size)].filter(Boolean).join(" · ") || undefined,
      icon: i === s.program ? "check-circle" : "file",
      tone: i === s.program ? "accent" : "neutral",
      ...(i === s.program ? { badge: "Selected" } : {}),
      action: `program:${i}`,
    })),
  });
  body.push(
    {
      type: "row",
      gap: "tight",
      children: [{ ...BROWSE_BUTTON, label: "Browse for another program…" }],
    },
    {
      type: "textInput",
      id: "title",
      name: "title",
      label: "Name in your library",
      // As typed: a cleaned value would count as a change and replace the text.
      value: core.inputText(s.title),
      placeholder: "The game's name",
      onChange: "titleChanged",
    },
    {
      type: "text",
      tone: "muted",
      size: "sm",
      text: "Release-group tags and version numbers were taken out, so Heronite can find the game's artwork and details.",
    },
  );
  return body;
}

function storageStep(s) {
  if (s.move) return moveNodes(s);
  const body = [...noteNodes(s), ...pendingNodes(s)];
  if (s.locations.length === 0) {
    body.push({
      type: "empty",
      icon: "hard-drive",
      title: "Where should the game go?",
      detail:
        "Choose the folder you keep your games in. To keep a list of storage locations, add them in this extension's settings.",
      actionLabel: "Choose folder…",
      action: "addLocation",
    });
    return body;
  }
  body.push(
    { type: "text", text: "Move the game to:" },
    {
      type: "list",
      items: s.locations.map((l, i) => ({
        id: `l${i}`,
        title: l.name,
        subtitle: core.displayText(
          [l.from === "settings" ? "A storage location from Settings" : "A folder you chose", core.spaceText(l.space)].filter(Boolean).join(" · "),
          300,
        ),
        icon: i === s.location ? "check-circle" : "hard-drive",
        tone: i === s.location ? "accent" : "neutral",
        ...(i === s.location ? { badge: "Selected" } : core.tooBig(s.size, l.space) ? { badge: "Too full" } : {}),
        action: `location:${i}`,
      })),
    },
    {
      type: "row",
      gap: "tight",
      children: [{ type: "button", label: "Use another folder…", action: "addLocation", icon: "folder-plus", variant: "ghost" }],
    },
  );
  const location = s.locations[s.location];
  if (location && core.tooBig(s.size, location.space)) {
    body.push({
      type: "banner",
      tone: "warning",
      text: core.displayText(
        `The game takes ${core.sizeText(s.size)} and ${location.name} has ${core.formatSize(location.space.free)} free. If it is on another drive than the download, the move will stop for lack of room (nothing is lost).`,
        1000,
      ),
    });
  }
  const summary = summaryNode(s);
  if (summary) body.push(summary);
  body.push({
    type: "text",
    tone: "muted",
    size: "sm",
    text: "Moving to another drive copies every file and can take a few minutes for a large game. The wizard shows how far it is.",
  });
  return body;
}

/** The Storage step while the game moves, and once it is in place. */
function moveNodes(s) {
  const m = s.move;
  if (m.status === "moved") {
    return [
      ...noteNodes(s),
      { type: "banner", tone: "success", text: core.displayText(`"${m.title}" is in ${m.locationName} now.`, 1000) },
      { type: "text", text: "One more click adds it to your library and finishes the import." },
      {
        type: "row",
        children: [{ type: "button", label: "Add to library", action: "addToLibrary", icon: "plus", variant: "primary" }],
      },
    ];
  }
  const fraction = core.moveFraction(m);
  return [
    ...noteNodes(s),
    { type: "text", text: core.displayText(`Moving "${m.title}" to ${m.locationName}…`, 1000) },
    {
      type: "progress",
      label: core.displayText(core.moveProgressText(m), 120),
      ...(fraction === null ? { indeterminate: true } : { value: fraction }),
    },
    {
      type: "text",
      tone: "muted",
      size: "sm",
      text: "A move to another drive copies every file. You can close this window: the move goes on, and the importer offers to finish the import the next time you open it.",
    },
  ];
}

function summaryNode(s) {
  const folder = s.folders[s.folder];
  const program = s.programs[s.program];
  const location = s.locations[s.location];
  if (!folder || !program || !location) return null;
  const plan = planOf(s);
  if (!plan) return null;
  const title = core.displayText(s.title, 120);
  const destName = core.destinationName(plan.gameRel, title, s.folderMode);
  const after = {
    fetch: "Heronite fetches its artwork and details",
    editor: "The metadata editor opens",
    nothing: "Nothing else",
  }[s.after];
  const size = s.size?.of === `${folder.handle}|${plan.gameRel}` ? core.sizeText(s.size) : "";
  const trash = folder.whole
    ? "Nothing: the folder you browsed to is moved whole"
    : plan.wrapperRel
      ? core.displayText(`What is left of "${plan.wrapperRel}"`, 300)
      : "Nothing: the download is the game's folder";
  return {
    type: "section",
    title: "What happens",
    children: [
      {
        type: "kv",
        items: [
          { label: "Game", value: title || "(no name)" },
          { label: "Program", value: core.displayText(plan.programInGame, 300) },
          { label: "Moved", value: core.displayText(`${folder.whole ? folder.name : plan.gameRel} → ${location.name} / ${destName}`, 600) },
          ...(size ? [{ label: "Size", value: size }] : []),
          { label: "Trash", value: trash },
          { label: "Then", value: after },
        ],
      },
    ],
  };
}

function noteNodes(s) {
  return s.note ? [{ type: "banner", tone: s.note.tone, text: s.note.text }] : [];
}

function pendingNodes(s) {
  const p = s.pending;
  if (!p) return [];
  const forget = (confirm) => ({ type: "button", label: "Forget it", action: "forgetPending", variant: "ghost", confirm });
  if (p.status === "moving") {
    return [
      {
        type: "card",
        tone: "neutral",
        title: "An import is still moving",
        children: [
          { type: "text", text: `"${p.title}" is still being copied to ${p.locationName}. Check again in a moment to add it to your library.` },
          {
            type: "row",
            gap: "tight",
            children: [
              { type: "button", label: "Check again", action: "checkPending", icon: "refresh" },
              forget("If the copy goes on, the game ends up in its storage location without being added. Forget this import?"),
            ],
          },
        ],
      },
    ];
  }
  return [
    {
      type: "card",
      tone: "accent",
      title: "An import did not finish",
      children: [
        {
          type: "text",
          text: `"${p.title}" was moved to ${p.locationName} but is not in your library yet (the wizard was closed before it was added).`,
        },
        {
          type: "row",
          gap: "tight",
          children: [
            { type: "button", label: "Add it now", action: "finishPending", icon: "plus", variant: "primary" },
            forget("The game's folder stays where it is, and it is not added. Forget this import?"),
          ],
        },
      ],
    },
  ];
}

// ---------------------------------------------------------------------------
// Small helpers.

async function setting(ctx, key) {
  try {
    return await ctx.call("settings.get", { key });
  } catch {
    return null;
  }
}

async function stored(ctx, key) {
  try {
    return await ctx.call("storage.get", { key });
  } catch {
    return null;
  }
}

/** Whether `rel` is in the folder `handle` (false when it cannot be told). */
async function exists(ctx, handle, rel) {
  try {
    await ctx.call("files.stat", { handle, rel });
    return true;
  } catch {
    return false;
  }
}

async function log(ctx, level, message) {
  try {
    await ctx.call(`log.${level}`, { message: core.displayText(message, 500) });
  } catch {
    // Logging must never be why something fails.
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The list index `arg` names, or -1. */
function index(arg, list) {
  const i = Number.parseInt(arg, 10);
  return Number.isInteger(i) && i >= 0 && i < list.length ? i : -1;
}

function asText(v) {
  return typeof v === "string" ? v.trim() : "";
}

/** A folder's name in quotes, as text shows it ("" when there is none). */
function quoted(name) {
  const n = core.displayText(name, 80);
  return n ? `"${n}"` : "";
}

const warning = (text) => ({ tone: "warning", text: core.displayText(text, 1000) });
const danger = (text) => ({ tone: "danger", text: core.displayText(text, 1000) });
