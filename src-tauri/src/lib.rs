//! Scrinium 本地文档库：扫描文件夹、抽取文本、预览与打开。
//! 只读用户选择的目录，不复制、不移动、不改名任何文件。

mod index;
pub mod mcp;

use index::{extract_text, scan, Entry};
use std::path::{Path, PathBuf};

#[tauri::command]
fn scan_folder(path: String) -> Result<Vec<Entry>, String> {
    let dir = PathBuf::from(&path);
    if dir.is_file() {
        let parent = dir.parent().map(PathBuf::from).ok_or_else(|| format!("无法定位父目录：{path}"))?;
        return Ok(scan(&parent));
    }
    if !dir.is_dir() {
        return Err(format!("不是有效文件夹：{path}"));
    }
    Ok(scan(&dir))
}

#[tauri::command]
fn read_text(path: String) -> Result<String, String> {
    let file = Path::new(&path);
    if !file.is_file() {
        return Err(format!("文件不存在：{path}"));
    }
    Ok(extract_text(file))
}

#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    let file = Path::new(&path);
    if !file.exists() {
        return Err(format!("文件不存在：{path}"));
    }
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("explorer").arg(file).spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(file).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(file).spawn();
    result.map(|_| ()).map_err(|error| error.to_string())
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    let file = Path::new(&path);
    if !file.exists() {
        return Err(format!("文件不存在：{path}"));
    }
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("explorer")
        .arg(format!("/select,{}", file.display()))
        .spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg("-R").arg(file).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open")
        .arg(file.parent().unwrap_or(file))
        .spawn();
    result.map(|_| ()).map_err(|error| error.to_string())
}

#[tauri::command]
fn write_text(path: String, content: String) -> Result<(), String> {
    let file = Path::new(&path);
    if let Some(parent) = file.parent() {
        if !parent.is_dir() {
            return Err(format!("目录不存在：{}", parent.display()));
        }
    }
    std::fs::write(file, content).map_err(|error| error.to_string())
}

#[tauri::command]
fn search_texts(paths: Vec<String>, terms: Vec<String>) -> Vec<String> {
    let needles: Vec<String> = terms
        .iter()
        .map(|item| item.to_lowercase())
        .filter(|item| !item.is_empty())
        .collect();
    if needles.is_empty() {
        return Vec::new();
    }
    paths
        .iter()
        .filter(|path| {
            let text = extract_text(Path::new(path)).to_lowercase();
            needles.iter().all(|needle| text.contains(needle))
        })
        .cloned()
        .collect()
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            scan_folder,
            read_text,
            open_path,
            reveal_path,
            write_text,
            search_texts
        ])
        .run(tauri::generate_context!())
        .expect("error while running Scrinium");
}
