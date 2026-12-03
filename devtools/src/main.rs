//! `hci-devtools`: the parts of `heronite-rs ext ...` an extension author
//! needs, without building the whole Heronite app (GPUI and all).
//!
//! It calls the very functions `heronite-rs ext check` and `heronite-rs ext
//! pack` call (`heronite_ext::devtools`), from the Heronite commit pinned in
//! `Cargo.toml`, so what passes here is what an install accepts and the
//! package it writes is byte for byte the one `heronite-rs` would write.
//!
//! ```text
//! hci-devtools check <dir>            read the folder exactly as an install does
//! hci-devtools pack <dir> [<out-dir>] write <out-dir>/<id>-<version>.heronite-ext
//! hci-devtools version <dir>          print the manifest's version (for CI)
//! hci-devtools index <package> <url> <out-dir> [<list name>]
//!                                     write <out-dir>/index.json: an extension
//!                                     list holding the package, as served at <url>
//! ```
//!
//! An extension list (`index`) is what Heronite reads in ☰ → Add-ons →
//! Extensions → Lists…: the release publishes one, so adding its address
//! once is enough for Heronite to offer every later version as an update.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use heronite_ext::devtools;
use serde_json::json;

const USAGE: &str = "\
usage: hci-devtools check <dir>
       hci-devtools pack <dir> [<out-dir>]
       hci-devtools version <dir>
       hci-devtools index <package.heronite-ext> <package-url> <out-dir> [<list name>]
";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let code = run(&args);
    ExitCode::from(code)
}

fn run(args: &[String]) -> u8 {
    match args.iter().map(String::as_str).collect::<Vec<_>>()[..] {
        ["check", dir] => {
            let report = devtools::check(Path::new(dir));
            print!("{}", report.render());
            u8::from(!report.ok())
        }
        ["pack", dir] => pack(Path::new(dir), Path::new(".")),
        ["pack", dir, out] => pack(Path::new(dir), Path::new(out)),
        ["version", dir] => match heronite_ext::package::read(Path::new(dir)) {
            Ok(pkg) => {
                println!("{}", pkg.manifest.version);
                0
            }
            Err(e) => {
                eprintln!("hci-devtools: {e}");
                1
            }
        },
        ["index", package, url, out] => index(Path::new(package), url, Path::new(out), "Custom Importer"),
        ["index", package, url, out, name] => index(Path::new(package), url, Path::new(out), name),
        _ => {
            eprint!("{USAGE}");
            2
        }
    }
}

/// A one-extension list for the packed `package`, downloaded from `url`,
/// written as `out/index.json` and read back as Heronite reads a list.
fn index(package: &Path, url: &str, out: &Path, name: &str) -> u8 {
    let fail = |e: &dyn std::fmt::Display| {
        eprintln!("hci-devtools: {e}");
        1
    };
    if !heronite_package::id::https_url(url) {
        return fail(&format!("{url} is not an https address"));
    }
    let bytes = match std::fs::read(package) {
        Ok(b) => b,
        Err(e) => return fail(&format!("{}: {e}", package.display())),
    };
    let pkg = match heronite_ext::package::read_zip(&bytes) {
        Ok(p) => p,
        Err(e) => return fail(&e),
    };
    let entry = devtools::index_entry(&pkg, url, &heronite_package::id::sha256_hex(&bytes), bytes.len() as u64);
    let list = json!({ "type": "extensions", "version": 1, "name": name.trim(), "extensions": [entry] });
    let text = serde_json::to_string_pretty(&list).expect("a list is JSON");
    match heronite_ext::index::parse(&text) {
        Ok(parsed) if parsed.warnings.is_empty() => {}
        Ok(parsed) => return fail(&parsed.warnings.join("; ")),
        Err(e) => return fail(&e),
    }
    if let Err(e) = std::fs::create_dir_all(out).and_then(|()| std::fs::write(out.join("index.json"), text)) {
        return fail(&format!("{}: {e}", out.display()));
    }
    println!("wrote {} ({} {})", out.join("index.json").display(), pkg.manifest.id, pkg.manifest.version);
    0
}

/// `check`, then `pack` when the folder passes: as `heronite-rs ext pack`.
fn pack(dir: &Path, out: &Path) -> u8 {
    let report = devtools::check(dir);
    if !report.ok() {
        print!("{}", report.render());
        return 1;
    }
    if let Err(e) = std::fs::create_dir_all(out) {
        eprintln!("hci-devtools: {}: {e}", out.display());
        return 1;
    }
    match devtools::pack(dir, out) {
        Ok(file) => {
            let file: PathBuf = file;
            let sha = std::fs::read(&file).map(|b| heronite_package::id::sha256_hex(&b)).unwrap_or_default();
            println!("packed {} (sha256 {sha})", file.display());
            0
        }
        Err(e) => {
            eprintln!("hci-devtools: {e}");
            1
        }
    }
}
