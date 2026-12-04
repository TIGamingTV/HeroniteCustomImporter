// The importer's pure logic: no host calls, no state. main.js asks Heronite
// for files and folders and hands what comes back to these functions, which
// keeps them easy to test outside Heronite (tests/core.test.mjs runs them
// under Node).
//
// Paths here are always what Heronite's file broker speaks: relative to a
// folder the user granted, with "/" between parts, never absolute.

/**
 * Executable names that say nothing about the game. When the chosen program
 * has one, the game is named after the folder it sits in instead.
 */
const GENERIC_PROGRAM_NAMES = new Set([
  "game", "launcher", "launch", "start", "play", "run", "setup", "install", "main",
  "app", "client", "bin", "binary", "executable", "default",
]);

/**
 * Scene/repacker tags and packaging noise that hurt metadata matching.
 * Compared in lower case.
 */
const NOISE_TOKENS = new Set([
  "repack", "multi", "codex", "plaza", "skidrow", "reloaded", "flt", "tenoke", "razor1911",
  "hoodlum", "empress", "goldberg", "rune", "doge", "prophet", "cpy", "fitgirl", "dodi",
  "elamigos", "gog", "proper", "incl", "dlc", "dlcs", "update", "crackfix", "readnfo", "x64", "x86",
  "win64", "win32", "linux", "portable", "repacked", "kaos", "darksiders", "tinyiso", "skidrowcodex",
]);

/**
 * Parts of a program's name that almost never belong to the game itself:
 * installers, redistributables, crash reporters. Heronite already leaves
 * the worst of them out of `files.findPrograms`; these are the rest.
 */
const NON_GAME_MARKERS = [
  "unins", "uninstall", "vcredist", "vc_redist", "dxsetup", "directx", "dotnet",
  "dotnetfx", "redist", "crashreport", "crashhandler", "setup", "install",
];

/** Program file extensions that are not part of a game's name. */
const PROGRAM_EXTENSIONS = new Set(["exe", "sh", "x86", "x86_64", "x64", "bin", "appimage", "run", "elf"]);

/** Characters Heronite refuses in any text it draws (a frame with one is refused whole). */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** Characters a folder name may not hold on Windows (or anywhere, for "/"). */
const NOT_IN_FILE_NAMES = /[<>:"/\\|?*]/g;

/** Names Windows reserves, whatever their extension. */
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * `text` made safe to show: invisible and control characters taken out,
 * runs of spaces made one, and at most `max` characters (an ellipsis ends
 * what is cut).
 */
export function displayText(text, max = 120) {
  const clean = String(text ?? "").replace(INVISIBLE, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  if (chars.length <= max) return clean;
  return `${chars.slice(0, Math.max(0, max - 1)).join("").trimEnd()}…`;
}

/** The most a text field's `value` may hold (Heronite refuses a longer one). */
const MAX_INPUT_CHARS = 4000;

/**
 * What a text field holds, made safe to send back as its `value`: only the
 * characters Heronite refuses are replaced and the length capped. Spaces are
 * not trimmed or merged. Heronite writes a `value` that differs from what the
 * user typed back into the field, so "Hollow " would lose its space while
 * the user is still typing.
 */
export function inputText(text, max = MAX_INPUT_CHARS) {
  return Array.from(String(text ?? "").replace(INVISIBLE, " ")).slice(0, max).join("");
}

/** The last part of `rel` ("Games/Hades/Hades.exe" -> "Hades.exe"). */
export function baseName(rel) {
  const parts = String(rel ?? "").split("/").filter(Boolean);
  return parts.length ? parts[parts.length - 1] : "";
}

/** `rel` without its last part ("a/b/c" -> "a/b", "a" -> ""). */
export function parentRel(rel) {
  const parts = String(rel ?? "").split("/").filter(Boolean);
  parts.pop();
  return parts.join("/");
}

/** `parts` joined into one relative path, empty parts left out. */
export function joinRel(...parts) {
  return parts
    .flatMap((p) => String(p ?? "").split("/"))
    .filter((p) => p && p !== ".")
    .join("/");
}

/**
 * `rel` relative to `base` when it is inside it ("Dl/Game/a.exe" in "Dl"
 * -> "Game/a.exe"); null when it is not.
 */
export function relativeTo(base, rel) {
  const b = joinRel(base);
  const r = joinRel(rel);
  if (!b) return r;
  const lb = b.toLowerCase();
  const lr = r.toLowerCase();
  if (lr === lb || !lr.startsWith(`${lb}/`)) return null;
  return r.slice(b.length + 1);
}

/** A program's file name without the extension that only says it is a program. */
export function programStem(name) {
  const n = String(name ?? "");
  const dot = n.lastIndexOf(".");
  if (dot <= 0) return n;
  const ext = n.slice(dot + 1).toLowerCase();
  return PROGRAM_EXTENSIONS.has(ext) ? n.slice(0, dot) : n;
}

/** Whether a token is a version or build marker (v1, v1.2.3, 1.0.4b) rather than part of the title. */
export function isVersionToken(token) {
  const t = String(token ?? "");
  return /^v\d+[a-z]?$/i.test(t) || /^v?\d+(\.\d+)+[a-z]?$/i.test(t);
}

/**
 * A scene-style folder or program name turned into something a metadata
 * source can match: anything from the first bracket on dropped, versions and
 * build numbers taken out, dots, underscores and dashes made spaces, and
 * release-group and packaging words removed. "" when nothing is left.
 *
 *   "Hollow.Knight.v1.5.78-GOG"          -> "Hollow Knight"
 *   "Celeste (2018) [FitGirl Repack]"    -> "Celeste"
 *   "Some_Game_Build_12345_x64"           -> "Some Game"
 */
export function cleanGameName(raw) {
  let name = String(raw ?? "");
  // "Game (2021) [FitGirl Repack]" -> "Game ".
  name = name.replace(/[[({].*$/s, "");
  // Dotted versions go before dots become spaces, or they would read as
  // separate numbers ("v1.2.3" -> "v1 2 3").
  name = name.replace(/(^|[\s._-])v?\d+(?:\.\d+)+[a-z]?(?=$|[\s._-])/gi, "$1");
  name = name.replace(/[._-]+/g, " ").replace(/\s\+\s.*$/, " ");
  const tokens = name.split(/\s+/).filter(Boolean);
  const kept = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const lower = token.toLowerCase();
    // "Build 12345", "Build12345".
    if (lower === "build" && i + 1 < tokens.length && /^\d+$/.test(tokens[i + 1])) {
      i += 1;
      continue;
    }
    if (/^build\d+$/i.test(token) || lower === "build") continue;
    if (NOISE_TOKENS.has(lower) || isVersionToken(token)) continue;
    // "MULTi10": the number of languages.
    if (/^multi\d+$/i.test(token)) continue;
    // Punctuation left on its own ("&" is part of titles; "+" or "~" are not).
    if (/^[^\p{L}\p{N}&]+$/u.test(token)) continue;
    kept.push(token);
  }
  return displayText(kept.join(" "), 120);
}

/**
 * The name a game gets from the program that starts it: the program's own
 * name, or, when that is generic (game.exe, launcher.exe, start.sh), the
 * folder it sits in. Cleaned of scene tags; never empty while there is any
 * name to give.
 */
export function suggestTitle(programRel) {
  const stem = programStem(baseName(programRel));
  let raw = stem;
  if (GENERIC_PROGRAM_NAMES.has(stem.toLowerCase())) {
    const folder = baseName(parentRel(programRel));
    if (folder) raw = folder;
  }
  const cleaned = cleanGameName(raw);
  return cleaned || displayText(raw, 120);
}

/** Whether `name` looks like an installer, redistributable or crash reporter. */
export function isLikelyNonGame(name) {
  const lower = programStem(name).toLowerCase();
  return NON_GAME_MARKERS.some((m) => lower.includes(m));
}

/**
 * The programs worth offering, in the order Heronite gave them (shallowest
 * first, then largest): installers and the like left out, unless that
 * would leave nothing to pick.
 */
export function rankPrograms(programs) {
  const list = Array.isArray(programs) ? programs.filter((p) => p && typeof p.rel === "string") : [];
  const games = list.filter((p) => !isLikelyNonGame(p.name ?? baseName(p.rel)));
  return games.length > 0 ? games : list;
}

/**
 * What an import moves and what it throws away, from the download folder
 * the user picked (`downloadRel`, a folder of the downloads folder) and the
 * program they picked in it (`programRel`, from the downloads folder too):
 *
 * - The program sits right in the download folder: that folder is the game.
 *   It is moved whole, and nothing is thrown away.
 * - The program sits deeper: the download folder is a wrapper, and only its
 *   part that holds the program (the first folder on the way) is the game.
 *   That part is moved, and what is left of the wrapper goes to the trash.
 *
 * Returns `{ gameRel, programInGame, wrapperRel }` (`wrapperRel` null when
 * nothing is thrown away), or null when the program is not in the folder.
 */
export function planImport(downloadRel, programRel) {
  const download = joinRel(downloadRel);
  const inside = relativeTo(download, programRel);
  if (!download || !inside) return null;
  const parts = inside.split("/");
  if (parts.length === 1) {
    return { gameRel: download, programInGame: inside, wrapperRel: null };
  }
  return {
    gameRel: joinRel(download, parts[0]),
    programInGame: parts.slice(1).join("/"),
    wrapperRel: download,
  };
}

/**
 * A safe folder name made from `text`: characters no file system takes
 * replaced, no trailing dots or spaces, no name Windows reserves. "" when
 * nothing usable is left.
 */
export function safeFolderName(text) {
  let name = displayText(text, 100).replace(NOT_IN_FILE_NAMES, " ").replace(/\s+/g, " ").trim();
  name = name.replace(/[. ]+$/, "");
  if (!name || name === "." || name === ".." || name.startsWith(".")) return "";
  if (WINDOWS_RESERVED.test(name)) name = `${name} (game)`;
  return name;
}

/**
 * The name the game's folder gets in the storage location: the folder's own
 * name ("keep", what the Playnite version did), or the game's title
 * ("title"), falling back to the folder's name when the title makes no
 * usable folder name.
 */
export function destinationName(gameRel, title, mode) {
  const own = baseName(gameRel);
  if (mode === "title") return safeFolderName(title) || own;
  return own;
}

/** A size in bytes, as people read it (1.4 GB, 820 KB). */
export function formatSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "";
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let value = n;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${Math.round(value)} ${value === 1 ? "byte" : "bytes"}`;
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** One line from an error, short enough for a banner. */
export function errorText(e) {
  const raw = e?.message ?? e ?? "unknown error";
  return displayText(String(raw), 300) || "unknown error";
}
