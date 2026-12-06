use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;
use zip::ZipArchive;

#[derive(Serialize, Clone)]
pub struct Entry {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub size: u64,
    pub modified: u64,
    pub preview: String,
    pub chars: u32,
}

const TEXT_EXT: &[&str] = &[
    "txt", "md", "csv", "log", "json", "xml", "html", "htm", "ini", "yaml", "yml",
];

const SKIP_DIRS: &[&str] = &["node_modules", "target", "dist", ".git", ".svn", "__pycache__"];

fn read_zip_text(path: &Path, want: &dyn Fn(&str) -> bool) -> String {
    let file = match File::open(path) {
        Ok(value) => value,
        Err(_) => return String::new(),
    };
    let mut archive = match ZipArchive::new(file) {
        Ok(value) => value,
        Err(_) => return String::new(),
    };
    let mut parts = Vec::new();
    for index in 0..archive.len() {
        let mut item = match archive.by_index(index) {
            Ok(value) => value,
            Err(_) => continue,
        };
        let name = item.name().to_string();
        if !want(&name) {
            continue;
        }
        let mut xml = String::new();
        if item.read_to_string(&mut xml).is_ok() {
            parts.push(strip_xml(&xml));
        }
        if parts.len() >= 60 {
            break;
        }
    }
    parts.join("\n")
}

pub fn extract_text(path: &Path) -> String {
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mut text = if TEXT_EXT.contains(&ext.as_str()) {
        match fs::read(path) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).to_string(),
            Err(_) => String::new(),
        }
    } else if ext == "docx" {
        read_zip_text(path, &|name| name == "word/document.xml")
    } else if ext == "xlsx" {
        read_zip_text(path, &|name| name == "xl/sharedStrings.xml")
    } else if ext == "pptx" {
        read_zip_text(path, &|name| {
            name.starts_with("ppt/slides/slide") && name.ends_with(".xml")
        })
    } else if ext == "pdf" {
        read_pdf_text(path)
    } else {
        String::new()
    };
    if text.len() > 400_000 {
        text.truncate(400_000);
    }
    text
}

fn read_pdf_text(path: &Path) -> String {
    let doc = match lopdf::Document::load(path) {
        Ok(value) => value,
        Err(_) => return String::new(),
    };
    let pages: Vec<u32> = doc.get_pages().keys().cloned().collect();
    if pages.is_empty() {
        return String::new();
    }
    // 逐页抽取：个别页的 ToUnicode 表坏了不能让整份文档变空
    let mut parts = Vec::new();
    for page in pages.into_iter().take(40) {
        if let Ok(text) = doc.extract_text(&[page]) {
            if !text.trim().is_empty() {
                parts.push(text);
            }
        }
    }
    parts.join("\n")
}

pub fn strip_xml(xml: &str) -> String {
    let mut out = String::with_capacity(xml.len() / 3);
    let mut in_tag = false;
    let mut last_space = true;
    for ch in xml.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                if !last_space {
                    out.push(' ');
                    last_space = true;
                }
            }
            _ if in_tag => {}
            '\n' | '\r' | '\t' => {
                if !last_space {
                    out.push(' ');
                    last_space = true;
                }
            }
            _ => {
                out.push(ch);
                last_space = ch.is_whitespace();
            }
        }
    }
    out.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .trim()
        .to_string()
}

fn preview_of(text: &str) -> String {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut preview: String = clean.chars().take(160).collect();
    if clean.chars().count() > 160 {
        preview.push('…');
    }
    preview
}

const CACHE_VERSION: u32 = 2;
const CACHE_TEXT_LIMIT: usize = 120_000;
const CACHE_MAX_FILES: usize = 3000;

#[derive(Serialize, Deserialize, Clone)]
pub struct CacheItem {
    pub mtime: u64,
    pub size: u64,
    pub chars: u32,
    pub preview: String,
    pub text: String,
}

#[derive(Serialize, Deserialize, Default)]
pub struct Cache {
    pub version: u32,
    pub files: HashMap<String, CacheItem>,
}

fn cache_file() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA")
        .ok()
        .map(PathBuf::from)
        .or_else(|| std::env::var("HOME").ok().map(|home| PathBuf::from(home).join(".cache")))
        .unwrap_or_else(std::env::temp_dir);
    base.join("Scrinium").join("index-cache.json")
}

static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
static CACHE_DIRTY: AtomicBool = AtomicBool::new(false);

fn load_from_disk() -> Cache {
    if let Ok(bytes) = fs::read(cache_file()) {
        if let Ok(parsed) = serde_json::from_slice::<Cache>(&bytes) {
            if parsed.version == CACHE_VERSION {
                return parsed;
            }
        }
    }
    Cache {
        version: CACHE_VERSION,
        files: HashMap::new(),
    }
}

pub fn cache() -> &'static Mutex<Cache> {
    CACHE.get_or_init(|| Mutex::new(load_from_disk()))
}

pub fn save_cache() {
    if !CACHE_DIRTY.swap(false, Ordering::SeqCst) {
        return;
    }
    let bytes = {
        let guard = match cache().lock() {
            Ok(value) => value,
            Err(_) => return,
        };
        match serde_json::to_vec(&*guard) {
            Ok(value) => value,
            Err(_) => return,
        }
    };
    let file = cache_file();
    if let Some(parent) = file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp = file.with_extension("tmp");
    if fs::write(&tmp, &bytes).is_ok() {
        let _ = fs::rename(&tmp, &file);
    }
}

fn stamp(meta: &fs::Metadata) -> (u64, u64) {
    let seconds = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|value| value.as_secs())
        .unwrap_or(0);
    (seconds, meta.len())
}

fn remember(path: &Path, meta: &fs::Metadata, text: &str) -> CacheItem {
    let (mtime, size) = stamp(meta);
    let item = CacheItem {
        mtime,
        size,
        chars: text.chars().count() as u32,
        preview: preview_of(text),
        text: if text.len() <= CACHE_TEXT_LIMIT {
            text.to_string()
        } else {
            text.chars().take(CACHE_TEXT_LIMIT).collect()
        },
    };
    if let Ok(mut guard) = cache().lock() {
        if guard.files.len() < CACHE_MAX_FILES || guard.files.contains_key(&path.to_string_lossy().to_string()) {
            guard.files.insert(path.to_string_lossy().to_string(), item.clone());
            CACHE_DIRTY.store(true, Ordering::SeqCst);
        }
    }
    item
}

/// 取文件文字：命中缓存（mtime + size 未变）直接用，否则重新抽取并记入缓存。
pub fn text_for(path: &Path) -> String {
    let meta = match fs::metadata(path) {
        Ok(value) => value,
        Err(_) => return String::new(),
    };
    if !meta.is_file() {
        return String::new();
    }
    let (mtime, size) = stamp(&meta);
    let key = path.to_string_lossy().to_string();
    if let Ok(guard) = cache().lock() {
        if let Some(item) = guard.files.get(&key) {
            if item.mtime == mtime && item.size == size {
                return item.text.clone();
            }
        }
    }
    let text = extract_text(path);
    remember(path, &meta, &text);
    text
}

fn make_entry(path: &Path) -> Option<Entry> {
    let meta = fs::metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext.is_empty() {
        return None;
    }
    let text = text_for(path);
    let chars = text.chars().count() as u32;
    let (modified, _) = stamp(&meta);
    Some(Entry {
        path: path.to_string_lossy().to_string(),
        name: path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("未命名")
            .to_string(),
        ext,
        size: meta.len(),
        modified,
        preview: preview_of(&text),
        chars,
    })
}

fn walk(dir: &Path, depth: u32, out: &mut Vec<Entry>) {
    if depth > 4 || out.len() >= 4000 {
        return;
    }
    let entries = match fs::read_dir(dir) {
        Ok(value) => value,
        Err(_) => return,
    };
    let mut dirs: Vec<PathBuf> = Vec::new();
    for item in entries.flatten() {
        let path = item.path();
        let name = item.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            if SKIP_DIRS.contains(&name.as_str()) {
                continue;
            }
            dirs.push(path);
            continue;
        }
        if let Some(entry) = make_entry(&path) {
            out.push(entry);
        }
        if out.len() >= 4000 {
            return;
        }
    }
    for child in dirs {
        walk(&child, depth + 1, out);
    }
}

pub fn scan(folder: &Path) -> Vec<Entry> {
    let mut out = Vec::new();
    walk(folder, 0, &mut out);
    out.sort_by(|a, b| b.modified.cmp(&a.modified));
    let seen: std::collections::HashSet<String> = out.iter().map(|item| item.path.clone()).collect();
    if let Ok(mut guard) = cache().lock() {
        let before = guard.files.len();
        guard.files.retain(|key, _| seen.contains(key));
        if guard.files.len() != before {
            CACHE_DIRTY.store(true, Ordering::SeqCst);
        }
    }
    save_cache();
    out
}
