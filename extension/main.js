// Custom Importer: turns a downloaded game folder into a ready-to-play
// Heronite game in three steps.
//
//   1. Download  pick the game's folder among the downloads folder's folders
//                that hold a program.
//   2. Program   pick the program that starts it, and the game's name.
//   3. Storage   pick where it goes. Finish moves the folder that holds the
//                program there, sends what is left of the download to the
//                trash, adds the game, and fetches its details.
//
// Heronite never hands an extension a path: the downloads folder and the
// storage locations are folders the user granted (handles), and every file
// operation is relative to one of them (lib/core.js).
//
// A move between drives copies every file, and a step of a wizard may take
// at most 120 s (Heronite's "Limits"). The import is written down before the
// move ("pending" in storage) and crossed off once the game is added, so an
// import whose move outlived its step is finished the next time the wizard
// opens.

import * as core from "./lib/core.js";

const SURFACE = "import";
const COMMAND = "import-game";

/** Folders of the downloads folder looked into, newest first. */
const MAX_FOLDERS = 200;
/** Programs offered for one game. */
const MAX_PROGRAMS = 100;
/** How deep inside a download a program is looked for (Heronite's most). */
const PROGRAM_DEPTH = 4;
/** Folders picked in the wizard (not in Settings) remembered as storage locations. */
const MAX_PICKED_LOCATIONS = 8;
/** How long to wait for the library to show a game just added. */
const WAIT_FOR_GAME_MS = 10_000;

const AFTER_IMPORT = new Set(["fetch", "editor", "nothing"]);
const FOLDER_NAMES = new Set(["keep", "title"]);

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
    after: "fetch",
    folderMode: "keep",
    pending: null,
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
  s.note = null;
  if (move === "back") {
    const to = Number.isInteger(msg.step) ? msg.step : s.step - 1;
    s.step = Math.max(0, Math.min(STEPS.length - 1, to));
    return frame(s);
  }
  if (move === "next") {
    if (s.step === 0) {
      if (!s.folders[s.folder]) return frame({ ...s, note: warning("Pick the folder of the game you downloaded.") });
      await loadPrograms(s, ctx);
      s.step = 1;
      return frame(s);
    }
    if (s.step === 1) {
      if (!s.programs[s.program]) return frame({ ...s, note: warning("Pick the program that starts the game.") });
      if (!core.displayText(s.title)) return frame({ ...s, note: warning("Give the game a name.") });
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
  const next = { ...s, scanning: true, folders: [], folder: -1, programs: [], program: -1 };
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
      found = await ctx.call("files.findPrograms", { handle: s.source.handle, rel: dir.rel, depth: PROGRAM_DEPTH });
    } catch (e) {
      await log(ctx, "debug", `skipping ${dir.rel}: ${core.errorText(e)}`);
      continue;
    }
    const programs = core.rankPrograms(found);
    if (programs.length === 0) continue;
    const first = programs[0];
    s.folders.push({
      rel: dir.rel,
      name: core.displayText(dir.name, 100) || "(folder)",
      count: programs.length,
      sample: core.displayText(core.relativeTo(dir.rel, first.rel) ?? first.name, 100),
    });
  }
  if (s.folders.length > 0) s.folder = 0;
}

async function loadPrograms(s, ctx) {
  const folder = s.folders[s.folder];
  let found = [];
  try {
    found = await ctx.call("files.findPrograms", { handle: s.source.handle, rel: folder.rel, depth: PROGRAM_DEPTH });
  } catch (e) {
    s.note = danger(`Heronite could not look inside "${folder.name}" (${core.errorText(e)}).`);
  }
  // Back on the folder of last time: the program and name picked for it stay.
  const sameFolder = s.programsOf === folder.rel;
  const previous = sameFolder ? s.programs[s.program]?.rel : undefined;
  s.programs = core
    .rankPrograms(found)
    .slice(0, MAX_PROGRAMS)
    .map((p) => ({ rel: p.rel, name: String(p.name ?? core.baseName(p.rel)), size: Number(p.size) || 0 }));
  s.programsOf = folder.rel;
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
  return frame({ ...s, locations, location: at, note: null });
}

// ---------------------------------------------------------------------------
// The import.

async function runImport(s, ctx) {
  const folder = s.folders[s.folder];
  const program = s.programs[s.program];
  const location = s.locations[s.location];
  if (!folder || !program) return frame({ ...s, step: 0, note: warning("Pick the game's folder and program first.") });
  if (!location) return frame({ ...s, note: warning("Pick where the game goes.") });
  const title = core.displayText(s.title, 120);
  if (!title) return frame({ ...s, step: 1, note: warning("Give the game a name.") });
  const plan = core.planImport(folder.rel, program.rel);
  if (!plan) return frame({ ...s, step: 1, note: danger("That program is not inside the folder you picked.") });
  const destName = core.destinationName(plan.gameRel, title, s.folderMode);
  if (!destName) return frame({ ...s, note: danger("The game's folder has a name Heronite cannot use.") });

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

  const pending = {
    version: 1,
    title,
    srcHandle: s.source.handle,
    gameRel: plan.gameRel,
    wrapperRel: plan.wrapperRel,
    destHandle: location.handle,
    destName,
    programInGame: plan.programInGame,
    locationName: location.name,
    startedAt: Date.now(),
  };
  await ctx.call("storage.set", { key: "pending", value: pending });
  try {
    await ctx.call("files.moveDir", { srcHandle: pending.srcHandle, srcRel: pending.gameRel, destHandle: pending.destHandle, destName });
  } catch (e) {
    // A copy between drives that was written but whose source could not be
    // removed still put the whole game in place: that import goes on.
    if (!(await exists(ctx, pending.destHandle, core.joinRel(destName, pending.programInGame)))) {
      await ctx.call("storage.delete", { key: "pending" });
      await log(ctx, "warn", `move failed: ${core.errorText(e)}`);
      return frame({ ...s, note: danger(`The game could not be moved: ${core.errorText(e)}. Nothing was changed.`) });
    }
    await log(ctx, "warn", `move reported "${core.errorText(e)}" but the game is in place`);
  }
  return await completeImport(s, pending, ctx);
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
      handleId: p.destHandle,
    });
    key = typeof added?.key === "string" ? added.key : null;
  } catch (e) {
    await ctx.call("storage.delete", { key: "pending" });
    await log(ctx, "error", `adding the game: ${core.errorText(e)}`);
    return frame({
      ...s,
      pending: null,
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
  if (!p || p.version !== 1 || typeof p.destHandle !== "string" || typeof p.destName !== "string") {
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
  // Heronite copies between drives into a staging folder beside the target.
  if (await exists(ctx, p.destHandle, `.heronite-move-${p.destName}.staging`)) {
    s.pending = { ...info, status: "moving" };
    return;
  }
  s.pending = null;
  await ctx.call("storage.delete", { key: "pending" });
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

function downloadStep(s) {
  const body = [...noteNodes(s), ...pendingNodes(s)];
  if (!s.source) {
    body.push({
      type: "empty",
      icon: "folder-open",
      title: "Where do your games download to?",
      detail:
        "Choose the folder your downloads land in (often Downloads). Heronite remembers it. You can also set it in this extension's settings.",
      actionLabel: "Choose folder…",
      action: "chooseSource",
    });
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
    ],
  });
  if (s.folders.length === 0) {
    body.push({
      type: "empty",
      icon: "search",
      title: "No games found here",
      detail:
        "Only folders with a program inside are listed (a Windows .exe, or a Linux game's launcher). If your game is somewhere else, choose that folder.",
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
        subtitle: core.displayText(`${f.count} ${f.count === 1 ? "program" : "programs"} · ${f.sample}`, 300),
        icon: i === s.folder ? "check-circle" : "folder",
        tone: i === s.folder ? "accent" : "neutral",
        ...(i === s.folder ? { badge: "Selected" } : {}),
        action: `folder:${i}`,
      })),
    },
  );
  return body;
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
      detail: "Go back and pick another folder.",
    });
    return body;
  }
  body.push({
    type: "text",
    text: `Pick the program that starts the game. The folder it sits in is what gets kept; anything else in "${folder.name}" goes to the trash.`,
  });
  body.push({
    type: "list",
    items: s.programs.map((p, i) => ({
      id: `p${i}`,
      title: core.displayText(core.relativeTo(folder.rel, p.rel) ?? p.name, 120),
      subtitle: [i === 0 ? "Suggested" : "", core.formatSize(p.size)].filter(Boolean).join(" · ") || undefined,
      icon: i === s.program ? "check-circle" : "file",
      tone: i === s.program ? "accent" : "neutral",
      ...(i === s.program ? { badge: "Selected" } : {}),
      action: `program:${i}`,
    })),
  });
  body.push(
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
  const body = noteNodes(s);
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
        subtitle: l.from === "settings" ? "A storage location from Settings" : "A folder you chose",
        icon: i === s.location ? "check-circle" : "hard-drive",
        tone: i === s.location ? "accent" : "neutral",
        ...(i === s.location ? { badge: "Selected" } : {}),
        action: `location:${i}`,
      })),
    },
    {
      type: "row",
      gap: "tight",
      children: [{ type: "button", label: "Use another folder…", action: "addLocation", icon: "folder-plus", variant: "ghost" }],
    },
  );
  const summary = summaryNode(s);
  if (summary) body.push(summary);
  body.push({
    type: "text",
    tone: "muted",
    size: "sm",
    text: "Moving to another drive copies every file and can take a few minutes for a large game. Keep Heronite open until it is done.",
  });
  return body;
}

function summaryNode(s) {
  const folder = s.folders[s.folder];
  const program = s.programs[s.program];
  const location = s.locations[s.location];
  if (!folder || !program || !location) return null;
  const plan = core.planImport(folder.rel, program.rel);
  if (!plan) return null;
  const title = core.displayText(s.title, 120);
  const destName = core.destinationName(plan.gameRel, title, s.folderMode);
  const after = {
    fetch: "Heronite fetches its artwork and details",
    editor: "The metadata editor opens",
    nothing: "Nothing else",
  }[s.after];
  return {
    type: "section",
    title: "What happens",
    children: [
      {
        type: "kv",
        items: [
          { label: "Game", value: title || "(no name)" },
          { label: "Program", value: core.displayText(plan.programInGame, 300) },
          { label: "Moved", value: core.displayText(`${plan.gameRel} → ${location.name} / ${destName}`, 600) },
          {
            label: "Trash",
            value: plan.wrapperRel
              ? core.displayText(`What is left of "${plan.wrapperRel}"`, 300)
              : "Nothing: the download is the game's folder",
          },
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
  if (p.status === "moving") {
    return [
      {
        type: "card",
        tone: "neutral",
        title: "An import is still moving",
        children: [
          { type: "text", text: `"${p.title}" is still being copied to ${p.locationName}. Check again in a moment to add it to your library.` },
          { type: "row", children: [{ type: "button", label: "Check again", action: "checkPending", icon: "refresh" }] },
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
          text: `"${p.title}" was moved to ${p.locationName} but is not in your library yet (a move between drives can outlast what Heronite lets one step take).`,
        },
        {
          type: "row",
          gap: "tight",
          children: [
            { type: "button", label: "Add it now", action: "finishPending", icon: "plus", variant: "primary" },
            {
              type: "button",
              label: "Forget it",
              action: "forgetPending",
              variant: "ghost",
              confirm: "The game's folder stays where it is, and it is not added. Forget this import?",
            },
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
