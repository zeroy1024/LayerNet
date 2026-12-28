use std::{env, fs, io, path::PathBuf};

fn emit_rerun(dir: &std::path::Path) -> io::Result<()> {
    println!("cargo:rerun-if-changed={}", dir.display());
    if !dir.is_dir() {
        return Ok(());
    }
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        if path.is_dir() {
            emit_rerun(&path)?;
        } else {
            println!("cargo:rerun-if-changed={}", path.display());
        }
    }
    Ok(())
}

// Embed only Vite's public entry point, logo, and built assets. Development
// builds can still run the API independently before the first web build.
fn main() -> io::Result<()> {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    emit_rerun(&manifest.join("../../migrations"))?;
    println!("cargo:rerun-if-changed=src/database/overview_postgres.sql");
    let dist = manifest.join("../../web/dist");
    emit_rerun(&dist)?;
    let mut source = String::from("&[\n");
    if dist.join("index.html").is_file() {
        let mut files = vec![dist.join("index.html"), dist.join("mark.svg")];
        for entry in fs::read_dir(dist.join("assets"))? {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                files.push(entry.path());
            }
        }
        files.sort();
        for file in files {
            let mime = match file.extension().and_then(|s| s.to_str()) {
                Some("html") => "text/html; charset=utf-8",
                Some("css") => "text/css; charset=utf-8",
                Some("js") => "text/javascript; charset=utf-8",
                Some("svg") => "image/svg+xml",
                _ => continue,
            };
            let path = format!(
                "/{}",
                file.strip_prefix(&dist)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/")
            );
            source.push_str(&format!(
                "({path:?}, {mime:?}, include_bytes!({file:?})),\n"
            ));
        }
    } else {
        println!("cargo:warning=web/dist not built. Only the API and ET listener are available.");
    }
    source.push(']');
    fs::write(
        PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("assets.rs"),
        source,
    )
}
