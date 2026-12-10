//! Scrinium 本地文档库：扫描文件夹、抽取文本、预览与打开。
//! 只读用户选择的目录，不复制、不移动、不改名任何文件。

pub mod apps;
mod index;
pub mod mcp;

use index::{scan, text_for, Entry};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::Emitter;

static WATCHER: OnceLock<Mutex<Option<notify::RecommendedWatcher>>> = OnceLock::new();

fn watcher_slot() -> &'static Mutex<Option<notify::RecommendedWatcher>> {
    WATCHER.get_or_init(|| Mutex::new(None))
}

#[tauri::command]
fn sibling_apps() -> Vec<apps::AppInfo> {
    apps::discover()
}

#[tauri::command]
fn open_with(exe: String, path: String) -> Result<(), String> {
    let program = PathBuf::from(&exe);
    if !program.is_file() {
        return Err(format!("找不到这个程序：{exe}"));
    }
    if !Path::new(&path).exists() {
        return Err(format!("文件不存在：{path}"));
    }
    std::process::Command::new(program)
        .arg(&path)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn launch_app(exe: String) -> Result<(), String> {
    let program = PathBuf::from(&exe);
    if !program.is_file() {
        return Err(format!("找不到这个程序：{exe}"));
    }
    std::process::Command::new(program)
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn take_open_request() -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    let index = args.iter().position(|item| item == "--open")?;
    let target = args.get(index + 1)?.clone();
    if Path::new(&target).exists() {
        Some(target)
    } else {
        None
    }
}

#[tauri::command]
fn watch_folder(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use notify::{RecursiveMode, Watcher};
    let dir = PathBuf::from(&path);
    if !dir.is_dir() {
        return Err(format!("不是有效文件夹：{path}"));
    }
    let mut slot = watcher_slot().lock().map_err(|error| error.to_string())?;
    *slot = None;
    let handle = app.clone();
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        if let Ok(event) = result {
            if event.kind.is_create() || event.kind.is_modify() || event.kind.is_remove() {
                let _ = handle.emit("scrinium://changed", ());
            }
        }
    })
    .map_err(|error| error.to_string())?;
    watcher
        .watch(&dir, RecursiveMode::Recursive)
        .map_err(|error| error.to_string())?;
    *slot = Some(watcher);
    Ok(())
}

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
    Ok(text_for(file))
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
fn copy_text(text: String) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
    clipboard.set_text(text).map_err(|error| error.to_string())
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

#[derive(serde::Serialize)]
struct Hit {
    path: String,
    line: usize,
    text: String,
}

fn needles_of(terms: &[String]) -> Vec<String> {
    terms
        .iter()
        .map(|item| item.to_lowercase())
        .filter(|item| !item.is_empty())
        .collect()
}

#[tauri::command]
fn search_hits(paths: Vec<String>, terms: Vec<String>, limit: usize) -> Vec<Hit> {
    let needles = needles_of(&terms);
    if needles.is_empty() {
        return Vec::new();
    }
    let mut out: Vec<Hit> = Vec::new();
    for path in &paths {
        if out.len() >= limit {
            break;
        }
        let text = text_for(Path::new(path));
        if text.is_empty() {
            continue;
        }
        let low = text.to_lowercase();
        if !needles.iter().all(|needle| low.contains(needle)) {
            continue;
        }
        let mut taken = 0;
        for (idx, line) in text.lines().enumerate() {
            if taken >= 2 || out.len() >= limit {
                break;
            }
            let lower = line.to_lowercase();
            if !needles.iter().all(|needle| lower.contains(needle)) {
                continue;
            }
            let mut snippet = line.trim().to_string();
            if snippet.chars().count() > 110 {
                snippet = snippet.chars().take(110).collect::<String>() + "…";
            }
            if snippet.is_empty() {
                continue;
            }
            out.push(Hit { path: path.clone(), line: idx + 1, text: snippet });
            taken += 1;
        }
    }
    index::save_cache();
    out
}

#[tauri::command]
fn xml_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn column_name(mut index: usize) -> String {
    let mut name = String::new();
    loop {
        name.insert(0, (b'A' + (index % 26) as u8) as char);
        if index < 26 {
            break;
        }
        index = index / 26 - 1;
    }
    name
}

#[tauri::command]
fn export_xlsx(path: String, headers: Vec<String>, rows: Vec<Vec<String>>) -> Result<(), String> {
    use std::io::Write;

    let widths: Vec<usize> = headers.iter().map(|_| 22).collect();
    let mut sheet = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">",
    );
    sheet.push_str("<cols>");
    for (index, width) in widths.iter().enumerate() {
        sheet.push_str(&format!(
            "<col min=\"{}\" max=\"{}\" width=\"{}\" customWidth=\"1\"/>",
            index + 1,
            index + 1,
            width
        ));
    }
    sheet.push_str("</cols><sheetData>");
    let mut write_row = |values: &[String], row_index: usize, sheet: &mut String| {
        sheet.push_str(&format!("<row r=\"{}\">", row_index));
        for (col, value) in values.iter().enumerate() {
            let text = xml_escape(value);
            sheet.push_str(&format!(
                "<c r=\"{}{}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>",
                column_name(col),
                row_index,
                text
            ));
        }
        sheet.push_str("</row>");
    };
    write_row(&headers, 1, &mut sheet);
    for (offset, row) in rows.iter().enumerate() {
        write_row(row, offset + 2, &mut sheet);
    }
    sheet.push_str("</sheetData><autoFilter ref=\"A1:");
    sheet.push_str(&column_name(headers.len().saturating_sub(1)));
    sheet.push_str(&format!("{}\"/></worksheet>", rows.len() + 1));

    let content_types = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/><Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/></Types>";
    let rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>";
    let workbook = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets><sheet name=\"台账\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>";
    let workbook_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/></Relationships>";

    let file = std::fs::File::create(&path).map_err(|error| format!("创建文件失败：{error}"))?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    let parts: [(&str, &str); 5] = [
        ("[Content_Types].xml", content_types),
        ("_rels/.rels", rels),
        ("xl/workbook.xml", workbook),
        ("xl/_rels/workbook.xml.rels", workbook_rels),
        ("xl/worksheets/sheet1.xml", sheet.as_str()),
    ];
    for (name, body) in parts {
        zip.start_file(name, options)
            .map_err(|error| format!("写入压缩包失败：{error}"))?;
        zip.write_all(body.as_bytes())
            .map_err(|error| format!("写入内容失败：{error}"))?;
    }
    zip.finish().map_err(|error| format!("收尾失败：{error}"))?;
    Ok(())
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
    let hits: Vec<String> = paths
        .iter()
        .filter(|path| {
            let text = text_for(Path::new(path)).to_lowercase();
            needles.iter().all(|needle| text.contains(needle))
        })
        .cloned()
        .collect();
    index::save_cache();
    hits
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
            copy_text,
            search_hits,
            search_texts,
            export_xlsx,
            watch_folder,
            sibling_apps,
            open_with,
            launch_app,
            take_open_request
        ])
        .run(tauri::generate_context!())
        .expect("error while running Scrinium");
}



