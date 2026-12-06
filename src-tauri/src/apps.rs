//! 套件联动：识别 Fangwork 下各软件的 release 产物，供「用…打开」使用。

use serde::Serialize;
use std::path::{Path, PathBuf};

#[derive(Serialize, Clone)]
pub struct AppInfo {
    pub id: String,
    pub name: String,
    pub exe: String,
    pub exts: Vec<String>,
    pub ready: bool,
}

struct Known {
    id: &'static str,
    name: &'static str,
    rel: &'static [&'static str],
    exts: &'static [&'static str],
}

const KNOWN: &[Known] = &[
    Known { id: "penna", name: "Penna", rel: &["Papyra/Penna/src-tauri/target/release/penna.exe"], exts: &["docx", "doc", "md", "txt", "rtf"] },
    Known { id: "soroban", name: "Soroban", rel: &["Papyra/Soroban/src-tauri/target/release/soroban.exe"], exts: &["xlsx", "xls", "csv"] },
    Known { id: "lanterna", name: "Lanterna", rel: &["Papyra/Lanterna/src-tauri/target/release/lanterna.exe"], exts: &["pptx", "ppt"] },
    Known { id: "voluma", name: "Voluma", rel: &["Papyra/Voluma/src-tauri/target/release/voluma.exe"], exts: &["pdf"] },
    Known { id: "chapter", name: "Chapter", rel: &["Chapter/src-tauri/target/release/chapter.exe"], exts: &["docx", "md", "txt"] },
    Known { id: "groma", name: "Groma", rel: &["Groma/src-tauri/target/release/groma.exe"], exts: &["docx", "md", "png", "jpg", "jpeg", "svg"] },
    Known { id: "tempus", name: "Tempus", rel: &["Tempus/scaffold/src-tauri/target/release/tempus.exe", "Tempus/src-tauri/target/release/tempus.exe"], exts: &["ics"] },
    Known { id: "scheda", name: "Scheda", rel: &["Scheda/target/release/scheda.exe", "Scheda/src-tauri/target/release/scheda.exe"], exts: &["json", "md"] },
    Known { id: "strata", name: "Strata", rel: &["Strata/src-tauri/target/release/strata.exe"], exts: &["obj", "glb", "gltf", "png"] },
    Known { id: "vexa", name: "Vexa", rel: &["Vexa/src-tauri/target/release/vexa.exe"], exts: &["json"] },
    Known { id: "floatstudio", name: "Float Studio", rel: &["FloatStudio/src-tauri/target/release/floatstudio.exe"], exts: &["cu", "copper"] },
    Known { id: "reelix", name: "Reelix", rel: &["Reelix/scaffold/src-tauri/target/release/reelix.exe", "Reelix/src-tauri/target/release/reelix.exe"], exts: &["mp4", "mov", "webm"] },
    Known { id: "fangbox", name: "FangBox", rel: &["FangBox/src-tauri/target/release/fangbox.exe"], exts: &["zip"] },
];

fn roots() -> Vec<PathBuf> {
    let mut list = Vec::new();
    if let Ok(fangwork) = std::env::var("FANGWORK_DIR") {
        list.push(PathBuf::from(fangwork));
    }
    list.push(PathBuf::from(r"D:\20533\deskbox\fangwork"));
    if let Ok(exe) = std::env::current_exe() {
        let mut cursor = exe.parent().map(Path::to_path_buf);
        for _ in 0..6 {
            if let Some(dir) = cursor {
                if dir.join("Papyra").is_dir() && !list.contains(&dir) {
                    list.push(dir.clone());
                }
                cursor = dir.parent().map(Path::to_path_buf);
            }
        }
    }
    list
}

fn resolve(rel: &[&str]) -> Option<PathBuf> {
    for root in roots() {
        for item in rel {
            let candidate = root.join(item);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn walk_release(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 4 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = path.file_name().and_then(|v| v.to_str()).unwrap_or("");
        if name == "release" {
            let Ok(files) = std::fs::read_dir(&path) else { continue };
            for file in files.flatten() {
                let exe = file.path();
                if exe.extension().and_then(|v| v.to_str()) != Some("exe") {
                    continue;
                }
                let stem = exe.file_stem().and_then(|v| v.to_str()).unwrap_or("");
                if stem.contains("mcp") || stem.contains("launcher") || stem.ends_with(".prev") {
                    continue;
                }
                out.push(exe);
            }
            continue;
        }
        if name == "target" || name == "src-tauri" || name == "scaffold" || name == "node_modules" || name.starts_with('.') {
            walk_release(&path, depth + 1, out);
            continue;
        }
        if depth < 2 {
            walk_release(&path, depth + 1, out);
        }
    }
}

fn extras(found: &mut Vec<AppInfo>) {
    for root in roots() {
        let Ok(entries) = std::fs::read_dir(&root) else { continue };
        for entry in entries.flatten() {
            let project = entry.path();
            if !project.is_dir() {
                continue;
            }
            let name = project.file_name().and_then(|v| v.to_str()).unwrap_or("");
            if name.starts_with('_') || name.starts_with('.') || name == "target" || name == "scaffold" {
                continue;
            }
            if !project.join("src-tauri").is_dir() && !project.join("Cargo.toml").is_file() {
                continue;
            }
            let mut exes = Vec::new();
            walk_release(&project, 0, &mut exes);
            for exe in exes {
                let path = exe.to_string_lossy().to_string();
                if found.iter().any(|item| item.exe == path) {
                    continue;
                }
                let id = name.to_lowercase().replace(' ', "-");
                if found.iter().any(|item| item.id == id) {
                    continue;
                }
                found.push(AppInfo {
                    id,
                    name: name.to_string(),
                    exe: path,
                    exts: Vec::new(),
                    ready: true,
                });
            }
        }
    }
}

pub fn discover() -> Vec<AppInfo> {
    let mut list: Vec<AppInfo> = Vec::new();
    for item in KNOWN {
        if let Some(path) = resolve(item.rel) {
            list.push(AppInfo {
                id: item.id.to_string(),
                name: item.name.to_string(),
                exe: path.to_string_lossy().to_string(),
                exts: item.exts.iter().map(|value| value.to_string()).collect(),
                ready: true,
            });
        }
    }
    extras(&mut list);
    list
}

