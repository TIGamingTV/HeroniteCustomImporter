// Unit tests of the importer's pure logic (extension/lib/core.js), run with
// Node's own test runner: `node --test tests/`. Heronite runs the same file
// in its QuickJS sandbox; nothing here may need Node-only features.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  baseName,
  cleanGameName,
  destinationName,
  displayText,
  errorText,
  formatSize,
  inputText,
  isLikelyNonGame,
  isMoveLeftover,
  isVersionToken,
  joinRel,
  moveFraction,
  moveProgressText,
  parentRel,
  planImport,
  planWhole,
  programStem,
  rankPrograms,
  relativeTo,
  safeFolderName,
  sizeText,
  spaceText,
  suggestTitle,
  tallyListing,
  tooBig,
  workDirOf,
} from "../extension/lib/core.js";

test("cleanGameName strips scene tags, versions and separators", () => {
  const cases = [
    ["Hollow.Knight.v1.5.78-GOG", "Hollow Knight"],
    ["Celeste (2018) [FitGirl Repack]", "Celeste"],
    ["Some_Game_Build_12345_x64", "Some Game"],
    ["Cyberpunk.2077.v2.1-RUNE", "Cyberpunk 2077"],
    ["Fallout 4", "Fallout 4"],
    ["Dead.Cells.v35.2-DOGE", "Dead Cells"],
    ["Stardew_Valley_1.6.8_Linux", "Stardew Valley"],
    ["Hades II {Early Access}", "Hades II"],
    ["Portal 2 + 5 DLCs", "Portal 2"],
    ["Ori.and.the.Will.of.the.Wisps.MULTi10-ElAmigos", "Ori and the Will of the Wisps"],
    ["Divinity - Original Sin 2", "Divinity Original Sin 2"],
    ["Mount & Blade", "Mount & Blade"],
    ["Build 1234", ""],
    ["[FitGirl]", ""],
    ["", ""],
  ];
  for (const [raw, want] of cases) assert.equal(cleanGameName(raw), want, raw);
});

test("isVersionToken knows versions from titles", () => {
  for (const t of ["v1", "v12", "1.0", "v1.2.3", "1.0.4b", "V2.0"]) assert.ok(isVersionToken(t), t);
  for (const t of ["2077", "4", "II", "vampire", "v", "1"]) assert.ok(!isVersionToken(t), t);
});

test("suggestTitle names the game after the program, or its folder when the program's name is generic", () => {
  assert.equal(suggestTitle("Hades/Hades.exe"), "Hades");
  assert.equal(suggestTitle("Celeste.v1.4-GOG/Game/game.exe"), "Game");
  assert.equal(suggestTitle("Wrapper/Dead.Cells.v35-DOGE/launcher.exe"), "Dead Cells");
  assert.equal(suggestTitle("Stardew/start.sh"), "Stardew");
  assert.equal(suggestTitle("Terraria/Terraria.x86_64"), "Terraria");
  assert.equal(suggestTitle("Outer.Wilds-CODEX/OuterWilds.exe"), "OuterWilds");
  // Only tags: the raw name rather than nothing.
  assert.equal(suggestTitle("x/FitGirl.exe"), "FitGirl");
});

test("programStem drops only program extensions", () => {
  assert.equal(programStem("Game.exe"), "Game");
  assert.equal(programStem("game.x86_64"), "game");
  assert.equal(programStem("start.sh"), "start");
  assert.equal(programStem("Some.Game"), "Some.Game");
  assert.equal(programStem("noext"), "noext");
  assert.equal(programStem(".hidden"), ".hidden");
});

test("rankPrograms leaves installers out unless nothing else is left", () => {
  const found = [
    { rel: "G/setup.exe", name: "setup.exe", size: 1, depth: 1 },
    { rel: "G/Game.exe", name: "Game.exe", size: 9, depth: 1 },
    { rel: "G/redist/vc_redist.x64.exe", name: "vc_redist.x64.exe", size: 5, depth: 2 },
    { rel: "G/bin/Game-Win64-Shipping.exe", name: "Game-Win64-Shipping.exe", size: 90, depth: 2 },
  ];
  assert.deepEqual(
    rankPrograms(found).map((p) => p.rel),
    ["G/Game.exe", "G/bin/Game-Win64-Shipping.exe"],
  );
  const onlyInstaller = [{ rel: "G/setup.exe", name: "setup.exe", size: 1, depth: 1 }];
  assert.deepEqual(rankPrograms(onlyInstaller), onlyInstaller);
  assert.deepEqual(rankPrograms(null), []);
  assert.deepEqual(rankPrograms([null, { name: "x" }]), []);
  assert.ok(isLikelyNonGame("UnityCrashHandler64.exe"));
  assert.ok(isLikelyNonGame("Setup_Game.exe"));
  assert.ok(!isLikelyNonGame("Celeste.exe"));
});

test("planImport keeps only the folder that holds the program", () => {
  // Nested: the wrapper's first folder on the way is the game; the wrapper goes.
  assert.deepEqual(planImport("Dl.Game-GRP", "Dl.Game-GRP/Game/bin/game.exe"), {
    gameRel: "Dl.Game-GRP/Game",
    programInGame: "bin/game.exe",
    wrapperRel: "Dl.Game-GRP",
  });
  // Flat: the download is the game; nothing goes.
  assert.deepEqual(planImport("Celeste", "Celeste/Celeste.exe"), {
    gameRel: "Celeste",
    programInGame: "Celeste.exe",
    wrapperRel: null,
  });
  // A program outside the folder, or no folder, is no plan.
  assert.equal(planImport("A", "B/game.exe"), null);
  assert.equal(planImport("", "game.exe"), null);
  assert.equal(planImport("A", "A"), null);
  // Folder names are matched without regard to case, as Windows does.
  assert.deepEqual(planImport("Game", "game/x.exe"), { gameRel: "Game", programInGame: "x.exe", wrapperRel: null });
});

test("relative path helpers", () => {
  assert.equal(baseName("a/b/c.exe"), "c.exe");
  assert.equal(baseName(""), "");
  assert.equal(parentRel("a/b/c"), "a/b");
  assert.equal(parentRel("a"), "");
  assert.equal(joinRel("a/", "", "./", "b/c"), "a/b/c");
  assert.equal(relativeTo("Dl", "Dl/Game/a.exe"), "Game/a.exe");
  assert.equal(relativeTo("Dl", "Dlx/a.exe"), null);
  assert.equal(relativeTo("Dl", "Dl"), null);
  assert.equal(relativeTo("", "x/y"), "x/y");
});

test("destinationName keeps the folder's name or uses a safe title", () => {
  assert.equal(destinationName("Dl/Hollow.Knight-GOG", "Hollow Knight", "keep"), "Hollow.Knight-GOG");
  assert.equal(destinationName("Dl/Hollow.Knight-GOG", "Hollow Knight", "title"), "Hollow Knight");
  assert.equal(destinationName("Dl/X", "Half-Life: Alyx?", "title"), "Half-Life Alyx");
  assert.equal(destinationName("Dl/X", "...", "title"), "X");
  // A folder granted by "Browse…" has no name the extension knows: the game's.
  assert.equal(destinationName("", "Hades", "keep"), "Hades");
  assert.equal(destinationName("", "Hades", "title"), "Hades");
  assert.equal(destinationName("", "...", "keep"), "");
  assert.equal(safeFolderName("CON"), "CON (game)");
  assert.equal(safeFolderName("nul.txt"), "nul.txt (game)");
  assert.equal(safeFolderName("Game. "), "Game");
  assert.equal(safeFolderName("a/b\\c"), "a b c");
  assert.equal(safeFolderName(".hidden"), "");
});

test("displayText removes what Heronite refuses to draw and caps the length", () => {
  assert.equal(displayText("a\u200bb\u202ec\nd\te"), "a b c d e");
  assert.equal(displayText("\ufeffTitle"), "Title");
  assert.equal(displayText("x".repeat(10), 5), "xxxx…");
  assert.equal(Array.from(displayText("😀".repeat(10), 5)).length, 5);
  assert.equal(displayText(null), "");
  assert.equal(displayText("  many   spaces  "), "many spaces");
});

test("inputText keeps what was typed, spaces included, minus what Heronite refuses", () => {
  // A field's value must be what the user typed, or Heronite types over it.
  assert.equal(inputText("Hollow "), "Hollow ");
  assert.equal(inputText("  two  spaces "), "  two  spaces ");
  assert.equal(inputText("a\u200bb\nc"), "a b c");
  assert.equal(inputText("x".repeat(5000)).length, 4000);
  assert.equal(Array.from(inputText("😀".repeat(10), 5)).length, 5);
  assert.equal(inputText(undefined), "");
});

test("formatSize and errorText", () => {
  assert.equal(formatSize(0), "0 bytes");
  assert.equal(formatSize(1), "1 byte");
  assert.equal(formatSize(1536), "1.5 KB");
  assert.equal(formatSize(5 * 1024 ** 3), "5.0 GB");
  assert.equal(formatSize(300 * 1024 ** 2), "300 MB");
  assert.equal(formatSize(-1), "");
  assert.equal(errorText(new Error("boom\nline two")), "boom line two");
  assert.equal(errorText("plain"), "plain");
  assert.equal(errorText(undefined), "unknown error");
});

test("planWhole moves the browsed folder whole, and workDirOf is the program's folder", () => {
  assert.deepEqual(planWhole("Hades.exe"), { gameRel: "", programInGame: "Hades.exe", wrapperRel: null });
  assert.deepEqual(planWhole("bin/x64/game.exe"), { gameRel: "", programInGame: "bin/x64/game.exe", wrapperRel: null });
  assert.equal(planWhole(""), null);
  assert.equal(workDirOf("Hollow Knight", "hollow_knight.exe"), "Hollow Knight");
  assert.equal(workDirOf("Game", "bin/x64/game.exe"), "Game/bin/x64");
});

test("isMoveLeftover knows Heronite's journal and staging folder of a copy in progress", () => {
  assert.ok(isMoveLeftover(".heronite-move-Hades.1a2b-0-3f9c.staging", "Hades"));
  assert.ok(isMoveLeftover(".heronite-move-Hades.1a2b-0-3f9c.journal", "Hades"));
  // Heronite 2.1's names, without a tag.
  assert.ok(isMoveLeftover(".heronite-move-Hades.staging", "Hades"));
  // Another game whose name starts the same, or something else entirely.
  assert.ok(!isMoveLeftover(".heronite-move-Hades.II.1a2b-0-3f9c.staging", "Hades"));
  assert.ok(!isMoveLeftover(".heronite-move-Hades II.1a2b-0-3f9c.staging", "Hades"));
  assert.ok(!isMoveLeftover("Hades", "Hades"));
  assert.ok(!isMoveLeftover(".heronite-move-Hades.1a2b-0-3f9c.staging", ""));
  assert.ok(isMoveLeftover(".heronite-move-Some.Game.1-2-3.staging", "Some.Game"));
});

test("tallyListing sums files and hands back the folders left to look into", () => {
  const entries = [
    { rel: "G/a.bin", name: "a.bin", kind: "file", size: 10 },
    { rel: "G/d", name: "d", kind: "dir", size: 0 },
    { rel: "G/d/b.bin", name: "b.bin", kind: "file", size: 5 },
    { rel: "G/d/e", name: "e", kind: "dir", size: 0 },
  ];
  assert.deepEqual(tallyListing(entries, "G", 2, 5000), { bytes: 15, deeper: ["G/d/e"], capped: false });
  assert.deepEqual(tallyListing(entries, "G", 1, 5000).deeper, ["G/d", "G/d/e"]);
  // The granted folder itself ("Browse…").
  assert.deepEqual(tallyListing([{ rel: "x", kind: "dir" }], "", 1, 5000).deeper, ["x"]);
  assert.equal(tallyListing(entries, "G", 2, 4).capped, true);
  assert.deepEqual(tallyListing(null, "G", 1, 10), { bytes: 0, deeper: [], capped: false });
});

test("space and size texts, and when a game does not fit", () => {
  const GB = 1024 ** 3;
  assert.equal(spaceText({ free: 210 * GB, total: 1024 * GB }), "210 GB free of 1.0 TB");
  assert.equal(spaceText({ free: 5 * GB }), "5.0 GB free");
  assert.equal(spaceText(null), "");
  assert.equal(sizeText({ bytes: 4 * GB, complete: true }), "4.0 GB");
  assert.equal(sizeText({ bytes: 4 * GB, complete: false }), "at least 4.0 GB");
  assert.equal(sizeText(null), "");
  assert.ok(tooBig({ bytes: 10 * GB, complete: true }, { free: 4 * GB }));
  assert.ok(tooBig({ bytes: 10 * GB, complete: false }, { free: 4 * GB }));
  assert.ok(!tooBig({ bytes: 1 * GB, complete: true }, { free: 4 * GB }));
  assert.ok(!tooBig(null, { free: 4 * GB }));
  assert.ok(!tooBig({ bytes: 10 * GB }, null));
});

test("a move's progress as a bar and in words", () => {
  const MB = 1024 ** 2;
  const copying = { phase: "copying", bytesDone: 256 * MB, bytesTotal: 1024 * MB, filesDone: 1200, filesTotal: 3400 };
  assert.equal(moveFraction(copying), 0.25);
  assert.equal(moveProgressText(copying), "Copying 256 MB of 1.0 GB (1,200 of 3,400 files)");
  assert.equal(moveFraction({ phase: "scanning", bytesDone: 0, bytesTotal: 0 }), null);
  assert.equal(moveProgressText({ phase: "scanning" }), "Counting the files to copy…");
  assert.equal(moveFraction({ phase: "verifying" }), 1);
  assert.equal(moveProgressText({ phase: "removing" }), "Removing the original…");
  assert.equal(moveFraction(null), null);
  assert.equal(moveProgressText(null), "Moving…");
  // The source grew during the copy: never past the end.
  assert.equal(moveFraction({ phase: "copying", bytesDone: 12, bytesTotal: 10 }), 1);
});
