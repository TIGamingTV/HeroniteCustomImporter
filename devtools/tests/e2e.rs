//! End-to-end tests of the extension in Heronite's real extension runtime.
//!
//! Each test loads `../extension` exactly as `heronite-rs --ext-dev` does
//! (Heronite's `ExtManager`, its broker and permission checks, its file
//! broker), runs `main.js` in the real sandbox process (`heronite-ext-host`,
//! QuickJS), and drives the wizard the way Heronite's window does: the same
//! `onSurface` payloads, with a user gesture for clicks and none for timers.
//! Only the library is a stand-in (`FakeLibrary`), so what the extension adds
//! and asks the app to do can be checked. Folders are real, and so is the move
//! and the trash. A `moveDir` effect is carried out as Heronite's window does
//! (`ExtManager::move_dir_for_user`), and its progress and result are sent
//! back to the wizard without a gesture.
//!
//! The host process is built from the Heronite commit pinned in Cargo.toml.
//! Point `HERONITE_EXT_HOST` at one, or the first test installs it into
//! `target/heronite-ext-host` (`cargo install`, a few minutes the first time).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use heronite_ext::hui::{parse_hui_update, HuiEffect, HuiSurface, HuiUpdate};
use heronite_ext::library_host::{
    AchievementRecord, GameQuery, GameRecord, GridPolicyPatch, LibraryChange, LibraryHost, NamedItem, NotificationRequest, PeriodStats,
    SessionRecord, SideloadSpec, WebLoginRequest,
};
use heronite_ext::net_broker::MemorySecretBackend;
use heronite_ext::storage::UndoEntry;
use heronite_ext::store_sync::{StoreGameEntry, StoreSyncReport};
use heronite_ext::supervisor::{InvokeOptions, SupervisorConfig};
use heronite_ext::{ExtManager, HandleId, Manifest, MoveProgress};
use serde_json::{json, Value};

/// Must match `rev` in Cargo.toml (checked by `the_pinned_heronite_is_the_one_in_cargo_toml`).
const HERONITE_REV: &str = "0bb0156b86ef6d25e9b7b0a12316503875a7d47e";
const HERONITE_GIT: &str = "https://github.com/RafaelGoulartB/Heronite";
const EXT_ID: &str = "custom-importer";
const SURFACE: &str = "import";

// ---------------------------------------------------------------------------
// The sandbox process, and where the trash is.

fn host_binary() -> PathBuf {
    static BIN: OnceLock<PathBuf> = OnceLock::new();
    BIN.get_or_init(|| {
        if let Some(path) = std::env::var_os("HERONITE_EXT_HOST").map(PathBuf::from) {
            assert!(path.is_file(), "HERONITE_EXT_HOST={} is not a file", path.display());
            return path;
        }
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/heronite-ext-host");
        let bin = root.join("bin").join(format!("heronite-ext-host{}", std::env::consts::EXE_SUFFIX));
        let stamp = root.join("rev");
        if bin.is_file() && std::fs::read_to_string(&stamp).is_ok_and(|r| r.trim() == HERONITE_REV) {
            return bin;
        }
        let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".into());
        let status = std::process::Command::new(cargo)
            .args(["install", "--locked", "--git", HERONITE_GIT, "--rev", HERONITE_REV, "--root"])
            .arg(&root)
            .arg("heronite-ext-host")
            .status()
            .expect("cargo install heronite-ext-host");
        assert!(status.success(), "cargo install heronite-ext-host failed");
        std::fs::write(&stamp, HERONITE_REV).unwrap();
        bin
    })
    .clone()
}

/// Every test's folders live under one directory (`target/tmp/e2e`, emptied
/// when the tests start), and the trash is redirected into it
/// (`XDG_DATA_HOME`, on the same file system as the folders), so nothing
/// reaches the real trash and a trashed folder can be found.
fn sandbox_root() -> &'static Path {
    static ROOT: OnceLock<PathBuf> = OnceLock::new();
    ROOT.get_or_init(|| {
        let dir = Path::new(env!("CARGO_TARGET_TMPDIR")).join("e2e");
        let _ = std::fs::remove_dir_all(&dir);
        let data = dir.join("xdg-data");
        std::fs::create_dir_all(&data).unwrap();
        // Set once, before any test touches the trash.
        std::env::set_var("XDG_DATA_HOME", &data);
        dir.canonicalize().unwrap()
    })
}

fn trashed(name: &str) -> bool {
    sandbox_root().join("xdg-data/Trash/files").join(name).exists()
}

// ---------------------------------------------------------------------------
// The stand-in library.

#[derive(Default)]
struct FakeLibrary {
    added: Mutex<Vec<SideloadSpec>>,
    games: Mutex<BTreeMap<String, GameRecord>>,
    /// Where each game's program is (what `games.findByPath` looks at).
    paths: Mutex<BTreeMap<String, PathBuf>>,
    /// `get_game` calls left before an added game shows (the app reloads its library).
    reload_lag: AtomicUsize,
    editor_opened: Mutex<Vec<String>>,
    fetched: Mutex<Vec<String>>,
    notified: Mutex<Vec<String>>,
    surfaces_opened: Mutex<Vec<String>>,
}

impl LibraryHost for FakeLibrary {
    fn get_game(&self, key: &str) -> Result<Option<GameRecord>, String> {
        if self.reload_lag.load(Ordering::SeqCst) > 0 {
            self.reload_lag.fetch_sub(1, Ordering::SeqCst);
            return Ok(None);
        }
        Ok(self.games.lock().unwrap().get(key).cloned())
    }
    fn query_games(&self, _: &GameQuery) -> Result<Vec<GameRecord>, String> {
        Ok(self.games.lock().unwrap().values().cloned().collect())
    }
    fn list_statuses(&self) -> Result<Vec<NamedItem>, String> {
        Ok(Vec::new())
    }
    fn list_categories(&self) -> Result<Vec<NamedItem>, String> {
        Ok(Vec::new())
    }
    fn list_smart_groups(&self) -> Result<Vec<NamedItem>, String> {
        Ok(Vec::new())
    }
    fn game_sessions(&self, _: &str) -> Result<Vec<SessionRecord>, String> {
        Ok(Vec::new())
    }
    fn game_achievements(&self, _: &str) -> Result<Vec<AchievementRecord>, String> {
        Ok(Vec::new())
    }
    fn stats_period(&self, days: u32) -> Result<PeriodStats, String> {
        Ok(PeriodStats { days, ..Default::default() })
    }
    fn cover_path(&self, _: &str) -> Result<Option<PathBuf>, String> {
        Ok(None)
    }
    fn find_games_by_path(&self, path: &Path) -> Result<Vec<String>, String> {
        Ok(self.paths.lock().unwrap().iter().filter(|(_, p)| p.starts_with(path)).map(|(k, _)| k.clone()).collect())
    }
    fn launch_command(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn stop_command(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn apply_batch(&self, _: &str, _: &str, _: Vec<LibraryChange>) -> Result<UndoEntry, String> {
        Err("not used".into())
    }
    fn undo_batch(&self, _: &str, _: &UndoEntry) -> Result<(), String> {
        Ok(())
    }
    fn add_local_game(&self, _: &str, spec: SideloadSpec) -> Result<String, String> {
        // As Heronite: the program must be a file that is there.
        if !Path::new(&spec.exe_path).is_file() {
            return Err(format!("{} is not a program file", spec.exe_path));
        }
        let mut added = self.added.lock().unwrap();
        let key = format!("sideload_{}", added.len() + 1);
        self.games.lock().unwrap().insert(
            key.clone(),
            GameRecord {
                key: key.clone(),
                app_name: key.clone(),
                store: "sideload".into(),
                title: spec.title.clone(),
                installed: true,
                ..Default::default()
            },
        );
        self.paths.lock().unwrap().insert(key.clone(), PathBuf::from(&spec.exe_path));
        added.push(spec);
        Ok(key)
    }
    fn sync_store_games(&self, _: &str, _: &str, _: Vec<StoreGameEntry>) -> Result<StoreSyncReport, String> {
        Ok(StoreSyncReport::default())
    }
    fn remove_owned_games(&self, _: &str, _: Vec<String>) -> Result<usize, String> {
        Ok(0)
    }
    fn open_metadata_editor(&self, key: &str) -> Result<(), String> {
        self.editor_opened.lock().unwrap().push(key.to_owned());
        Ok(())
    }
    fn open_covers(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn open_game_settings(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn fetch_metadata(&self, key: &str) -> Result<(), String> {
        self.fetched.lock().unwrap().push(key.to_owned());
        Ok(())
    }
    fn notify(&self, _: &str, req: NotificationRequest) -> Result<(), String> {
        self.notified.lock().unwrap().push(req.message);
        Ok(())
    }
    fn navigate(&self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn set_grid_policy(&self, _: &str, _: GridPolicyPatch) -> Result<(), String> {
        Ok(())
    }
    fn start_web_login(&self, _: &str, _: WebLoginRequest) -> Result<(), String> {
        Ok(())
    }
    fn open_surface(&self, _: &str, surface: &str, _: Value) -> Result<(), String> {
        self.surfaces_opened.lock().unwrap().push(surface.to_owned());
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// A Heronite with the extension running from its folder, and the wizard.

struct Rig {
    downloads: PathBuf,
    games: PathBuf,
    manager: ExtManager,
    manifest: Manifest,
    library: Arc<FakeLibrary>,
}

fn rig(name: &str) -> Rig {
    let dir = sandbox_root().join(name);
    let _ = std::fs::remove_dir_all(&dir);
    let downloads = dir.join("Downloads");
    let games = dir.join("Games");
    std::fs::create_dir_all(&downloads).unwrap();
    std::fs::create_dir_all(&games).unwrap();
    let mut cfg = SupervisorConfig::new(host_binary());
    cfg.sandboxed = false;
    cfg.tick = Duration::from_millis(20);
    let library = Arc::new(FakeLibrary::default());
    let manager = ExtManager::with_secrets(dir.join("heronite"), cfg, library.clone(), Arc::new(MemorySecretBackend::new()));
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../extension");
    let manifest = manager.register_dev(&folder).expect("the extension loads");
    Rig { downloads: downloads.canonicalize().unwrap(), games: games.canonicalize().unwrap(), manager, manifest, library }
}

/// A frame the wizard answered, read as Heronite reads it.
struct Answer {
    raw: Value,
    update: HuiUpdate,
}

impl Answer {
    fn state(&self) -> Value {
        self.raw["state"].clone()
    }
    fn text(&self) -> String {
        self.raw["surface"].to_string()
    }
    fn step(&self) -> usize {
        match &self.update.surface {
            Some(HuiSurface::Wizard { current_step, .. }) => *current_step,
            other => panic!("not a wizard: {other:?}"),
        }
    }
    fn effects(&self) -> &[HuiEffect] {
        &self.update.effects
    }
    fn closes(&self) -> bool {
        self.effects().iter().any(|e| matches!(e, HuiEffect::Close))
    }
    fn index_of(&self, list: &str, name: &str) -> usize {
        self.state()[list]
            .as_array()
            .unwrap()
            .iter()
            .position(|f| f["name"] == name || f["rel"].as_str().is_some_and(|r| r.ends_with(name)))
            .unwrap_or_else(|| panic!("{name} is not in {list}: {}", self.state()[list]))
    }
}

impl Rig {
    fn grant(&self, pick: &str, path: &Path, setting: Option<&str>) -> String {
        self.manager.grants(EXT_ID).unwrap().grant_handle(&self.manifest, pick, path, None, setting).unwrap().0
    }

    fn set(&self, key: &str, value: Value) {
        self.manager.settings(EXT_ID).unwrap().set(&self.manifest.settings, key, value).unwrap();
    }

    /// The downloads folder and one storage location set in Settings.
    fn configure(&self) {
        let source = self.grant("source", &self.downloads, Some("source"));
        let storage = self.grant("storage", &self.games, Some("storage"));
        self.set("source", json!(source));
        self.set("storage", json!([{ "name": "Games SSD", "path": storage }]));
    }

    fn surface(&self, payload: Value, gesture: bool) -> Answer {
        let opts = InvokeOptions::interactive();
        let raw = if gesture {
            self.manager.invoke_with_gesture(EXT_ID, "onSurface", payload, opts)
        } else {
            self.manager.invoke(EXT_ID, "onSurface", payload, opts)
        }
        .expect("onSurface answers");
        let update = parse_hui_update(EXT_ID, SURFACE, raw.clone()).unwrap_or_else(|e| panic!("Heronite refuses the frame: {e}\n{raw}"));
        Answer { raw, update }
    }

    /// The wizard opened (a click on the menu entry).
    fn open(&self) -> Answer {
        self.surface(json!({ "surface": SURFACE, "phase": "open", "props": null }), true)
    }

    /// What the user did (`gesture`) or a timer or answer did (no gesture), with the state Heronite kept.
    fn send(&self, state: &Value, msg: Value, gesture: bool) -> Answer {
        self.surface(json!({ "surface": SURFACE, "phase": "update", "state": state, "msg": msg }), gesture)
    }

    fn click(&self, state: &Value, action: &str) -> Answer {
        self.send(state, json!({ "action": action }), true)
    }

    /// The wizard opened and its scan (a timer) done.
    fn open_and_scan(&self) -> Answer {
        let opened = self.open();
        let scheduled = opened.effects().iter().any(|e| matches!(e, HuiEffect::Schedule { action, .. } if action == "scan"));
        assert!(scheduled, "the scan runs after the first frame: {}", opened.raw);
        assert!(opened.text().contains("Looking for games"), "{}", opened.text());
        self.send(&opened.state(), json!({ "action": "scan" }), false)
    }

    fn kv(&self, key: &str) -> Option<Value> {
        self.manager.broker().context(EXT_ID).unwrap().kv.get(key).unwrap()
    }

    /// Carries out the `moveDir` effects of `answer` as Heronite's window
    /// does (on a turn the user caused), and gives the messages it would
    /// send the wizard: the progress reports, then the result.
    fn run_moves(&self, answer: &Answer) -> Vec<Value> {
        let mut msgs = Vec::new();
        for effect in answer.effects() {
            let HuiEffect::MoveDir { move_id, src_handle, src_rel, dest_handle, dest_name, on_progress, on_done } = effect else {
                continue;
            };
            let mut reports: Vec<MoveProgress> = Vec::new();
            let res =
                self.manager.move_dir_for_user(EXT_ID, src_handle, src_rel, dest_handle, dest_name, &AtomicBool::new(false), &mut |p| {
                    reports.push(p)
                });
            if let Some(action) = on_progress {
                for p in reports {
                    msgs.push(json!({
                        "action": action, "moveId": move_id, "phase": serde_json::to_value(p.phase).unwrap(),
                        "bytesDone": p.bytes_done, "bytesTotal": p.bytes_total, "filesDone": p.files_done, "filesTotal": p.files_total,
                    }));
                }
            }
            msgs.push(match res {
                Ok(rel) => json!({ "action": on_done, "moveId": move_id, "ok": true, "rel": rel }),
                Err(e) => json!({ "action": on_done, "moveId": move_id, "ok": false, "error": e.to_string() }),
            });
        }
        msgs
    }

    /// Messages that come without a user's click (a move's reports), in
    /// order; the wizard's last answer.
    fn deliver(&self, state: &Value, msgs: Vec<Value>) -> Answer {
        let mut last: Option<Answer> = None;
        for msg in msgs {
            let at = last.as_ref().map_or_else(|| state.clone(), Answer::state);
            let answer = self.send(&at, msg, false);
            // A stale report is answered with nothing: the state stays.
            if answer.raw.get("state").is_some() {
                last = Some(answer);
            }
        }
        last.expect("the wizard answered the move")
    }

    /// Finish clicked on the Storage step: the move, and the frame that
    /// says the game is in place.
    fn finish_and_move(&self, state: &Value) -> Answer {
        let finish = self.click(state, "wizard:finish");
        assert!(
            finish.effects().iter().any(|e| matches!(e, HuiEffect::MoveDir { .. })),
            "Finish asks Heronite to move the game: {}",
            finish.raw
        );
        assert!(finish.text().contains("Moving"), "{}", finish.text());
        let msgs = self.run_moves(&finish);
        let moved = self.deliver(&finish.state(), msgs);
        assert_eq!(moved.state()["move"]["status"], "moved", "{}", moved.raw);
        assert!(moved.text().contains("addToLibrary"), "{}", moved.text());
        moved
    }

    /// The whole import from the Storage step: Finish, the move, and the
    /// "Add to library" click.
    fn import(&self, state: &Value) -> Answer {
        let moved = self.finish_and_move(state);
        self.click(&moved.state(), "addToLibrary")
    }

    /// A game already in the library, its program at `exe`.
    fn add_library_game(&self, key: &str, title: &str, exe: &Path) {
        let record = GameRecord {
            key: key.into(),
            app_name: key.into(),
            store: "sideload".into(),
            title: title.into(),
            installed: true,
            ..Default::default()
        };
        self.library.games.lock().unwrap().insert(key.into(), record);
        self.library.paths.lock().unwrap().insert(key.into(), exe.to_path_buf());
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.manager.supervisor().shutdown_all();
    }
}

/// The `value` of the name field in a frame, as Heronite would draw it.
fn title_field(answer: &Answer) -> Option<String> {
    fn find(node: &Value) -> Option<String> {
        if node["type"] == "textInput" && node["name"] == "title" {
            return Some(node["value"].as_str().unwrap_or_default().to_owned());
        }
        match node {
            Value::Array(items) => items.iter().find_map(find),
            Value::Object(fields) => fields.values().find_map(find),
            _ => None,
        }
    }
    find(&answer.raw["surface"])
}

fn write(path: &Path, bytes: &[u8]) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, bytes).unwrap();
}

// ---------------------------------------------------------------------------
// The tests.

#[test]
fn the_pinned_heronite_is_the_one_in_cargo_toml() {
    let cargo = include_str!("../Cargo.toml");
    assert!(cargo.matches(HERONITE_REV).count() >= 2, "Cargo.toml and HERONITE_REV disagree");
}

#[test]
fn the_extension_passes_heronites_install_check() {
    let folder = Path::new(env!("CARGO_MANIFEST_DIR")).join("../extension");
    let report = heronite_ext::devtools::check(&folder);
    assert!(report.ok(), "{}", report.render());
}

#[test]
fn the_command_opens_the_wizard() {
    let r = rig("command");
    let v = r.manager.invoke_with_gesture(EXT_ID, "onCommand", json!({ "command": "import-game", "args": null }), InvokeOptions::command());
    assert_eq!(v.unwrap(), json!({ "ok": true }));
    assert_eq!(*r.library.surfaces_opened.lock().unwrap(), ["import"]);
}

#[test]
fn a_nested_download_moves_only_the_game_and_trashes_the_rest() {
    let r = rig("nested");
    r.configure();
    r.set("folderName", json!("title"));
    // A wrapper with junk, and the game one folder down.
    let wrapper = "Hollow.Knight.v1.5.78-GOG";
    write(&r.downloads.join(wrapper).join("readme.nfo"), b"release notes");
    write(&r.downloads.join(wrapper).join("Hollow Knight/hollow_knight.exe"), b"MZ game");
    write(&r.downloads.join(wrapper).join("Hollow Knight/data/level0"), b"data");
    write(&r.downloads.join(wrapper).join("Hollow Knight/unins000.exe"), b"MZ uninstaller");
    // Not a game: no program inside.
    write(&r.downloads.join("Holiday photos/a.jpg"), b"\xff\xd8\xff");

    let scanned = r.open_and_scan();
    assert_eq!(scanned.step(), 0);
    let folders = scanned.state()["folders"].clone();
    assert_eq!(folders.as_array().unwrap().len(), 1, "only folders with a program: {folders}");
    let at = scanned.index_of("folders", wrapper);
    let picked = r.click(&scanned.state(), &format!("folder:{at}"));

    let step2 = r.click(&picked.state(), "wizard:next");
    assert_eq!(step2.step(), 1);
    let programs = step2.state()["programs"].clone();
    assert_eq!(programs.as_array().unwrap().len(), 1, "the uninstaller is left out: {programs}");
    assert_eq!(step2.state()["title"], "hollow knight", "named after the program, tags out");

    // The user corrects the name, then goes on.
    let step3 = r.send(&step2.state(), json!({ "action": "wizard:next", "step": 1, "values": { "title": "Hollow Knight" } }), true);
    assert_eq!(step3.step(), 2);
    assert_eq!(step3.state()["location"], 0, "the only storage location is picked");
    assert!(step3.text().contains("What happens"), "{}", step3.text());

    let done = r.import(&step3.state());
    assert!(done.closes(), "{}", done.raw);
    let toast = done.raw["effects"][0]["message"].as_str().unwrap().to_owned();
    assert!(toast.contains("Added \"Hollow Knight\"") && toast.contains("trash"), "{toast}");

    // Moved: only the game, under its name.
    let game = r.games.join("Hollow Knight");
    assert!(game.join("hollow_knight.exe").is_file());
    assert!(game.join("data/level0").is_file());
    assert!(!r.games.join(wrapper).exists());
    // The rest of the download went to the trash, not away.
    assert!(!r.downloads.join(wrapper).exists());
    assert!(trashed(wrapper), "the wrapper is in the trash");
    assert!(r.downloads.join("Holiday photos/a.jpg").is_file(), "other downloads are left alone");

    let added = r.library.added.lock().unwrap().clone();
    assert_eq!(added.len(), 1);
    assert_eq!(added[0].title, "Hollow Knight");
    assert_eq!(Path::new(&added[0].exe_path), game.join("hollow_knight.exe"));
    assert_eq!(added[0].work_dir.as_deref().map(Path::new), Some(game.as_path()), "it starts in the program's folder");
    assert_eq!(*r.library.fetched.lock().unwrap(), ["sideload_1"], "metadata fetched by default");
    assert!(r.kv("pending").is_none(), "nothing left to finish");
    let storage = r.manager.settings(EXT_ID).unwrap().get(&r.manifest.settings, "storage").unwrap().unwrap()[0]["path"].clone();
    assert_eq!(r.kv("lastLocation"), Some(storage), "the next import starts with the same location");
}

#[test]
fn a_flat_download_moves_whole_trashes_nothing_and_can_open_the_editor() {
    let r = rig("flat");
    r.configure();
    r.set("afterImport", json!("editor"));
    write(&r.downloads.join("Celeste/Celeste.exe"), b"MZ celeste");
    write(&r.downloads.join("Celeste/Content/a.bin"), b"x");
    // The library takes a moment to show the new game.
    r.library.reload_lag.store(3, Ordering::SeqCst);

    let scanned = r.open_and_scan();
    let at = scanned.index_of("folders", "Celeste");
    let s = r.click(&scanned.state(), &format!("folder:{at}")).state();
    let s = r.click(&s, "wizard:next").state();
    assert_eq!(s["title"], "Celeste");
    let s = r.click(&s, "wizard:next").state();
    // The wizard's own Finish button also adds the game once it is in place.
    let moved = r.finish_and_move(&s);
    let done = r.click(&moved.state(), "wizard:finish");
    assert!(done.closes(), "{}", done.raw);
    let editor = done.effects().iter().find_map(|e| match e {
        HuiEffect::OpenMetadataEditor { game_key } => Some(game_key.clone()),
        _ => None,
    });
    assert_eq!(editor.as_deref(), Some("sideload_1"), "the editor opens once the game is listed");
    assert!(r.library.fetched.lock().unwrap().is_empty());

    assert!(r.games.join("Celeste/Celeste.exe").is_file(), "kept its own name");
    assert!(r.games.join("Celeste/Content/a.bin").is_file());
    assert!(!r.downloads.join("Celeste").exists());
    assert!(!trashed("Celeste"), "nothing goes to the trash");
}

#[test]
fn a_taken_destination_is_refused_and_nothing_moves() {
    let r = rig("taken");
    r.configure();
    write(&r.downloads.join("Celeste/Celeste.exe"), b"MZ celeste");
    write(&r.games.join("Celeste/old.txt"), b"already here");

    let scanned = r.open_and_scan();
    let s = r.click(&scanned.state(), "folder:0").state();
    let s = r.click(&s, "wizard:next").state();
    let s = r.click(&s, "wizard:next").state();
    let refused = r.click(&s, "wizard:finish");
    assert!(!refused.closes());
    assert_eq!(refused.state()["note"]["tone"], "danger");
    assert!(refused.text().contains("already has a folder named"), "{}", refused.text());
    assert!(r.downloads.join("Celeste/Celeste.exe").is_file(), "the download is untouched");
    assert!(r.games.join("Celeste/old.txt").is_file());
    assert!(r.library.added.lock().unwrap().is_empty());
    assert!(r.kv("pending").is_none());
}

#[test]
fn without_a_users_click_nothing_is_moved() {
    let r = rig("gesture");
    r.configure();
    write(&r.downloads.join("Celeste/Celeste.exe"), b"MZ celeste");
    let scanned = r.open_and_scan();
    let s = r.click(&scanned.state(), "folder:0").state();
    let s = r.click(&s, "wizard:next").state();
    let s = r.click(&s, "wizard:next").state();
    // Finish arriving without a gesture (as a timer would): Heronite drops
    // the moveDir effect of such a turn, so it never runs here either.
    let asked = r.send(&s, json!({ "action": "wizard:finish" }), false);
    assert!(asked.effects().iter().any(|e| matches!(e, HuiEffect::MoveDir { .. })));
    let check = asked.effects().iter().find_map(|e| match e {
        HuiEffect::Schedule { action, .. } if action.starts_with("moveCheck:") => Some(action.clone()),
        _ => None,
    });
    let check = check.expect("a look at the move is scheduled");
    assert!(r.kv("pending").is_some(), "written down before the move");
    // The look a few seconds later: nothing moved, nothing copying.
    let undone = r.send(&asked.state(), json!({ "action": check }), false);
    assert!(undone.text().contains("did not start"), "{}", undone.text());
    assert!(undone.state()["move"].is_null());
    assert!(r.downloads.join("Celeste/Celeste.exe").is_file());
    assert!(!r.games.join("Celeste").exists());
    assert!(r.kv("pending").is_none(), "a move that did not happen is not left pending");

    // A game in place cannot be added without a click either: adding needs
    // one, which the move's own last message does not carry.
    let moved = r.finish_and_move(&undone.state());
    let refused = r.send(&moved.state(), json!({ "action": "addToLibrary" }), false);
    assert!(refused.text().contains("could not be added"), "{}", refused.text());
    assert!(r.library.added.lock().unwrap().is_empty());
}

#[test]
fn with_no_downloads_folder_it_asks_for_one_and_remembers_it() {
    let r = rig("first-run");
    write(&r.downloads.join("Celeste/Celeste.exe"), b"MZ celeste");
    let opened = r.open();
    assert!(opened.effects().is_empty(), "nothing to scan yet");
    assert!(opened.text().contains("chooseSource"), "{}", opened.text());
    // "Choose folder…": Heronite's folder chooser.
    let asked = r.click(&opened.state(), "chooseSource");
    assert!(
        matches!(asked.effects(), [HuiEffect::PickFolder { pick_id, on_result }] if pick_id == "source" && on_result == "sourcePicked"),
        "{}",
        asked.raw
    );
    // What Heronite sends back once the user picked (and it granted) the folder.
    let handle = r.grant("source", &r.downloads, None);
    let msg = json!({ "action": "sourcePicked", "pickId": "source", "handleId": handle, "display": "Downloads" });
    let picked = r.send(&opened.state(), msg, true);
    assert!(picked.effects().iter().any(|e| matches!(e, HuiEffect::Schedule { .. })));
    let scanned = r.send(&picked.state(), json!({ "action": "scan" }), false);
    assert_eq!(scanned.state()["folders"][0]["name"], "Celeste");
    assert_eq!(r.kv("lastSource").unwrap()["handle"], json!(handle));
    // Next time it starts there.
    let again = r.open_and_scan();
    assert_eq!(again.state()["folders"][0]["name"], "Celeste");
    assert!(again.text().contains("\\\"Downloads\\\""), "{}", again.text());

    // No storage location yet: one can be chosen in the wizard.
    let s = r.click(&again.state(), "wizard:next").state();
    let s = r.click(&s, "wizard:next");
    assert!(s.text().contains("addLocation"), "{}", s.text());
    let storage = r.grant("storage", &r.games, None);
    let msg = json!({ "action": "locationPicked", "pickId": "storage", "handleId": storage, "display": "Games" });
    let s = r.send(&s.state(), msg, true);
    assert_eq!(s.state()["location"], 0);
    assert_eq!(r.kv("pickedLocations").unwrap()[0]["handle"], json!(storage));
    let done = r.import(&s.state());
    assert!(done.closes(), "{}", done.raw);
    assert!(r.games.join("Celeste/Celeste.exe").is_file());
}

#[test]
fn an_import_whose_move_outlived_its_step_is_finished_next_time() {
    let r = rig("pending");
    r.configure();
    let source = r.manager.settings(EXT_ID).unwrap().get(&r.manifest.settings, "source").unwrap().unwrap();
    let storage = r.manager.settings(EXT_ID).unwrap().get(&r.manifest.settings, "storage").unwrap().unwrap()[0]["path"].clone();
    // The move finished after Heronite stopped waiting: the game is in place,
    // the wrapper's leftovers are still in Downloads, and the import is written down.
    write(&r.games.join("Game/game.exe"), b"MZ game");
    write(&r.downloads.join("Wrapper-GRP/junk.nfo"), b"junk");
    let pending = json!({
        "version": 1, "title": "Some Game", "srcHandle": source, "gameRel": "Wrapper-GRP/Game", "wrapperRel": "Wrapper-GRP",
        "destHandle": storage, "destName": "Game", "programInGame": "game.exe", "locationName": "Games SSD", "startedAt": 1
    });
    r.manager.broker().context(EXT_ID).unwrap().kv.set("pending", &pending).unwrap();

    let opened = r.open();
    assert!(opened.text().contains("An import did not finish") && opened.text().contains("finishPending"), "{}", opened.text());
    let done = r.click(&opened.state(), "finishPending");
    assert!(done.closes(), "{}", done.raw);
    assert_eq!(r.library.added.lock().unwrap()[0].title, "Some Game");
    assert!(!r.downloads.join("Wrapper-GRP").exists() && trashed("Wrapper-GRP"));
    assert!(r.kv("pending").is_none());

    // Still being copied from another drive (Heronite's journal, then its
    // staging folder, beside the target): it waits.
    let still = json!({
        "version": 2, "id": "import-x", "title": "Other", "srcHandle": source, "gameRel": "Other", "wrapperRel": null,
        "destHandle": storage, "destName": "Other", "programInGame": "o.exe", "locationName": "Games SSD", "whole": false, "startedAt": 1
    });
    r.manager.broker().context(EXT_ID).unwrap().kv.set("pending", &still).unwrap();
    write(&r.games.join(".heronite-move-Other.1f2e-3-9ab.journal"), b"{}");
    let opened = r.open();
    assert!(opened.text().contains("still being copied"), "{}", opened.text());
    write(&r.games.join(".heronite-move-Other.1f2e-3-9ab.staging/x"), b"partial");
    let opened = r.open();
    assert!(opened.text().contains("still being copied"), "{}", opened.text());
    assert!(r.kv("pending").is_some());

    // Meanwhile no other import starts: it would take the first one's place.
    write(&r.downloads.join("Celeste/Celeste.exe"), b"MZ celeste");
    let s = r.send(&opened.state(), json!({ "action": "scan" }), false).state();
    let s = r.click(&s, "wizard:next").state();
    let s = r.click(&s, "wizard:next").state();
    let refused = r.click(&s, "wizard:finish");
    assert!(refused.effects().is_empty(), "{}", refused.raw);
    assert!(refused.text().contains("Finish or forget the import of"), "{}", refused.text());
    assert!(r.downloads.join("Celeste/Celeste.exe").is_file());

    // Another game's copy does not count.
    std::fs::remove_dir_all(r.games.join(".heronite-move-Other.1f2e-3-9ab.staging")).unwrap();
    std::fs::remove_file(r.games.join(".heronite-move-Other.1f2e-3-9ab.journal")).unwrap();
    write(&r.games.join(".heronite-move-Other Game.1f2e-4-9ab.staging/x"), b"partial");
    // Never moved at all: forgotten quietly.
    let opened = r.open();
    assert!(!opened.text().contains("Other"), "{}", opened.text());
    assert!(r.kv("pending").is_none());
}

#[test]
fn a_wizard_closed_during_the_move_finishes_the_import_next_time() {
    let r = rig("closed");
    r.configure();
    write(&r.downloads.join("Celeste-GRP/Celeste/Celeste.exe"), b"MZ celeste");
    write(&r.downloads.join("Celeste-GRP/readme.nfo"), b"nfo");
    let scanned = r.open_and_scan();
    let s = r.click(&scanned.state(), "wizard:next").state();
    let s = r.click(&s, "wizard:next").state();
    let finish = r.click(&s, "wizard:finish");
    // The move happens, but the wizard was closed: no message reaches it.
    let msgs = r.run_moves(&finish);
    assert_eq!(msgs.last().unwrap()["ok"], true, "{msgs:?}");
    assert!(r.games.join("Celeste/Celeste.exe").is_file());

    let opened = r.open();
    assert!(opened.text().contains("An import did not finish"), "{}", opened.text());
    let done = r.click(&opened.state(), "finishPending");
    assert!(done.closes(), "{}", done.raw);
    assert_eq!(r.library.added.lock().unwrap()[0].title, "Celeste");
    assert!(trashed("Celeste-GRP"));
    assert!(r.kv("pending").is_none());
}

#[test]
fn a_failed_move_changes_nothing() {
    let r = rig("failed");
    r.configure();
    write(&r.downloads.join("Celeste/Celeste.exe"), b"MZ celeste");
    let scanned = r.open_and_scan();
    let s = r.click(&scanned.state(), "wizard:next").state();
    let s = r.click(&s, "wizard:next").state();
    let finish = r.click(&s, "wizard:finish");
    // Something took the name between Finish and the move.
    write(&r.games.join("Celeste/save.dat"), b"mine");
    let msgs = r.run_moves(&finish);
    let failed = r.deliver(&finish.state(), msgs);
    assert!(failed.text().contains("could not be moved"), "{}", failed.text());
    assert!(failed.state()["move"].is_null());
    assert_eq!(failed.step(), 2);
    assert!(r.downloads.join("Celeste/Celeste.exe").is_file());
    assert!(r.games.join("Celeste/save.dat").is_file());
    assert!(r.kv("pending").is_none());
    // While it moved, the wizard did not let anything else change.
    let still = r.click(&finish.state(), "wizard:back");
    assert_eq!(still.step(), 2);
    assert_eq!(still.state()["move"]["status"], "moving");
}

#[test]
fn a_game_is_moved_between_drives() {
    // /dev/shm is another file system than the home folder on Linux: the
    // move becomes Heronite's copy, check and remove.
    let shm = Path::new("/dev/shm");
    if !shm.is_dir() {
        eprintln!("no /dev/shm: skipped");
        return;
    }
    let r = rig("cross-device");
    let other = tempfile::tempdir_in(shm).unwrap();
    let games = other.path().canonicalize().unwrap();
    let source = r.grant("source", &r.downloads, Some("source"));
    let storage = r.grant("storage", &games, Some("storage"));
    r.set("source", json!(source));
    r.set("storage", json!([{ "name": "RAM disk", "path": storage }]));
    write(&r.downloads.join("Wrapper/Game/start.exe"), b"MZ start");
    write(&r.downloads.join("Wrapper/Game/data.pak"), &vec![7u8; 1 << 20]);

    let scanned = r.open_and_scan();
    let s = r.click(&scanned.state(), "folder:0").state();
    let s = r.click(&s, "wizard:next").state();
    assert_eq!(s["title"], "Game", "a generic program name: the folder's name");
    let s = r.click(&s, "wizard:next").state();
    let finish = r.click(&s, "wizard:finish");
    let msgs = r.run_moves(&finish);
    // Heronite reports each phase of the copy; the wizard shows them.
    let phases: Vec<&str> = msgs.iter().filter_map(|m| m["phase"].as_str()).collect();
    assert!(phases.contains(&"copying") && phases.contains(&"removing"), "{msgs:?}");
    let copying = msgs.iter().position(|m| m["phase"] == "copying").unwrap();
    let progress = r.deliver(&finish.state(), msgs[..=copying].to_vec());
    assert!(progress.text().contains("Copying"), "{}", progress.text());
    let moved = r.deliver(&progress.state(), msgs[copying + 1..].to_vec());
    assert_eq!(moved.state()["move"]["status"], "moved");
    let done = r.click(&moved.state(), "addToLibrary");
    assert!(done.closes(), "{}", done.raw);
    assert!(games.join("Game/start.exe").is_file());
    assert_eq!(std::fs::metadata(games.join("Game/data.pak")).unwrap().len(), 1 << 20);
    assert!(!r.downloads.join("Wrapper").exists());
}

#[test]
fn a_typed_name_is_kept_while_programs_change() {
    let r = rig("typing");
    r.configure();
    write(&r.downloads.join("Some.Game-GRP/Some Game/SomeGame.exe"), b"MZ game");
    write(&r.downloads.join("Some.Game-GRP/Some Game/tools/Editor.exe"), b"MZ editor");
    let scanned = r.open_and_scan();
    let s = r.click(&scanned.state(), "wizard:next").state();
    assert_eq!(s["title"], "SomeGame");
    // Typing: Heronite sends the field's value. The answer must be a frame whose
    // field holds exactly that value, spaces included. A frame left with the
    // old value makes Heronite put the old name back into the field.
    let typing = r.send(&s, json!({ "action": "titleChanged", "name": "title", "value": "Some " }), true);
    assert_eq!(typing.step(), 1);
    assert_eq!(title_field(&typing).as_deref(), Some("Some "), "{}", typing.raw);
    let typed = r.send(&typing.state(), json!({ "action": "titleChanged", "name": "title", "value": "Some Game" }), true);
    assert_eq!(title_field(&typed).as_deref(), Some("Some Game"), "{}", typed.raw);
    assert_eq!(typed.state()["title"], "Some Game");
    // Another program: the name the user wrote stays, in the field too.
    let editor = typed.index_of("programs", "Editor.exe");
    let other = r.send(&typed.state(), json!({ "action": format!("program:{editor}"), "values": { "title": "Some Game" } }), true);
    assert_eq!(other.state()["title"], "Some Game");
    assert_eq!(title_field(&other).as_deref(), Some("Some Game"));
    assert_eq!(other.state()["program"], editor);
    // The name typed is the name the game gets.
    let s = r.click(&other.state(), "wizard:next").state();
    let done = r.import(&s);
    assert!(done.closes(), "{}", done.raw);
    assert_eq!(r.library.added.lock().unwrap()[0].title, "Some Game");
}

#[test]
fn an_empty_name_is_refused() {
    let r = rig("empty-name");
    r.configure();
    write(&r.downloads.join("Celeste/Celeste.exe"), b"MZ celeste");
    let scanned = r.open_and_scan();
    let other = r.click(&scanned.state(), "wizard:next");
    // An empty name is refused.
    let empty = r.send(&other.state(), json!({ "action": "wizard:next", "values": { "title": "  " } }), true);
    assert_eq!(empty.step(), 1);
    assert_eq!(empty.state()["note"]["tone"], "warning");
}

#[test]
fn a_broken_state_starts_the_wizard_again() {
    let r = rig("broken");
    r.configure();
    let v = r.send(&json!({ "nonsense": true }), json!({ "action": "folder:9" }), true);
    assert_eq!(v.step(), 0);
    assert!(v.effects().iter().any(|e| matches!(e, HuiEffect::Schedule { .. })));
}

#[test]
fn a_program_browsed_to_moves_its_whole_folder() {
    let r = rig("browse");
    r.configure();
    // A game outside the downloads folder (another drive, say).
    let elsewhere = r.downloads.parent().unwrap().join("Elsewhere");
    write(&elsewhere.join("Hades/Hades.exe"), b"MZ hades");
    write(&elsewhere.join("Hades/Content/a.pak"), b"pak");
    write(&elsewhere.join("Hades/x64/HadesVk.exe"), b"MZ vk");
    let scanned = r.open_and_scan();
    assert!(scanned.text().contains("browseProgram"), "{}", scanned.text());
    let asked = r.click(&scanned.state(), "browseProgram");
    assert!(
        matches!(asked.effects(), [HuiEffect::PickFile { pick_id, on_result, .. }] if pick_id == "program" && on_result == "programPicked"),
        "{}",
        asked.raw
    );
    // Heronite grants the program's folder and answers the program inside it.
    let granted =
        r.manager.grants(EXT_ID).unwrap().grant_pick(&r.manifest, "program", &elsewhere.join("Hades/Hades.exe"), None, None).unwrap();
    assert_eq!(granted.rel.as_deref(), Some("Hades.exe"));
    let msg =
        json!({ "action": "programPicked", "pickId": "program", "handleId": granted.handle.0, "rel": "Hades.exe", "display": "Hades.exe" });
    let step2 = r.send(&asked.state(), msg, true);
    assert_eq!(step2.step(), 1);
    assert_eq!(step2.state()["programs"][step2.state()["program"].as_u64().unwrap() as usize]["rel"], "Hades.exe");
    assert_eq!(step2.state()["title"], "Hades");
    assert_eq!(step2.state()["programs"].as_array().unwrap().len(), 2, "the folder's other programs are offered too");

    let step3 = r.click(&step2.state(), "wizard:next");
    assert!(step3.text().contains("moved whole"), "{}", step3.text());
    let moved = r.finish_and_move(&step3.state());
    let done = r.click(&moved.state(), "addToLibrary");
    assert!(done.closes(), "{}", done.raw);

    // The whole folder moved, named after the game (Heronite does not tell its name).
    assert!(r.games.join("Hades/Hades.exe").is_file());
    assert!(r.games.join("Hades/Content/a.pak").is_file());
    assert!(!elsewhere.join("Hades").exists());
    assert!(!trashed("Hades"), "nothing goes to the trash");
    // Heronite takes the folder's handle back once it moved.
    assert!(r.manager.grants(EXT_ID).unwrap().handle(&HandleId(granted.handle.0.clone())).is_none());
    let added = r.library.added.lock().unwrap().clone();
    assert_eq!(Path::new(&added[0].exe_path), r.games.join("Hades/Hades.exe"));
}

#[test]
fn a_program_heronite_will_not_share_says_why() {
    let r = rig("browse-refused");
    r.configure();
    let scanned = r.open_and_scan();
    let msg = json!({ "action": "programPicked", "pickId": "program", "error": "the file is directly in your home folder" });
    let refused = r.send(&scanned.state(), msg, true);
    assert_eq!(refused.step(), 0);
    assert_eq!(refused.state()["note"]["tone"], "danger");
    assert!(refused.text().contains("a folder of its own"), "{}", refused.text());
    // Cancelled: nothing changes.
    let cancelled = r.send(&scanned.state(), json!({ "action": "programPicked", "cancelled": true }), true);
    assert!(cancelled.update.surface.is_none());
}

#[test]
fn a_download_a_library_game_runs_from_is_not_imported() {
    let r = rig("duplicate");
    r.configure();
    write(&r.downloads.join("Celeste/Celeste.exe"), b"MZ celeste");
    write(&r.downloads.join("Hades/Hades.exe"), b"MZ hades");
    r.add_library_game("steam_1", "Celeste", &r.downloads.join("Celeste/Celeste.exe"));

    let scanned = r.open_and_scan();
    let at = scanned.index_of("folders", "Celeste");
    assert_eq!(scanned.state()["folders"][at]["inLibrary"], "Celeste");
    assert!(scanned.text().contains("Already in your library"), "{}", scanned.text());
    let other = scanned.index_of("folders", "Hades");
    assert!(scanned.state()["folders"][other]["inLibrary"].is_null());

    let s = r.click(&scanned.state(), &format!("folder:{at}")).state();
    let refused = r.click(&s, "wizard:next");
    assert_eq!(refused.step(), 0);
    assert_eq!(refused.state()["note"]["tone"], "danger");
    assert!(refused.text().contains("already runs from this folder"), "{}", refused.text());
    assert!(r.downloads.join("Celeste/Celeste.exe").is_file());
}

#[test]
fn the_storage_step_shows_free_space_and_the_games_size() {
    let r = rig("space");
    r.configure();
    // More entries than Heronite lists in one call, some deeper than it lists.
    let game = r.downloads.join("Big/Big");
    write(&game.join("Big.exe"), &[1u8; 1000]);
    for d in 0..51 {
        for f in 0..100 {
            write(&game.join(format!("data/{d}/{f}.bin")), &[2u8; 10]);
        }
    }
    write(&game.join("a/b/c/d/e/f/g/h/deep.bin"), &[3u8; 7]);
    write(&r.downloads.join("Big/readme.nfo"), b"not part of the game");
    let expected = 1000 + 51 * 100 * 10 + 7;

    let scanned = r.open_and_scan();
    let s = r.click(&scanned.state(), "wizard:next").state();
    let step3 = r.click(&s, "wizard:next");
    let state = step3.state();
    assert_eq!(state["size"]["bytes"], expected, "{}", state["size"]);
    assert_eq!(state["size"]["complete"], true);
    let space = &state["locations"][0]["space"];
    assert!(space["free"].as_u64().is_some() && space["total"].as_u64().unwrap() > 0, "{space}");
    assert!(step3.text().contains(" free of "), "{}", step3.text());
    assert!(step3.text().contains("\"Size\""), "{}", step3.text());
}
