//! Scrinium 自带 MCP（Model Context Protocol）stdio 服务。
//! `Scrinium.exe --mcp` 进入本模块，仅通过 stdin / stdout 交换 JSON-RPC。
//! 工具只读本机文件夹，不写文件、不改文件名。

use crate::index::{extract_text, scan};
use serde_json::{json, Value};
use std::io::{BufRead, Write};
use std::path::Path;

const PROTOCOL_FALLBACK: &str = "2024-11-05";

pub fn run_stdio() -> i32 {
    eprintln!("[scrinium-mcp] stdio server ready");
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(value) => value,
            Err(error) => {
                eprintln!("[scrinium-mcp] read error: {error}");
                return 1;
            }
        };
        if line.trim().is_empty() {
            continue;
        }
        let request: Value = match serde_json::from_str(line.trim()) {
            Ok(value) => value,
            Err(error) => {
                eprintln!("[scrinium-mcp] invalid json: {error}");
                let response = error_response(Value::Null, -32700, "JSON 解析失败");
                let _ = writeln!(stdout, "{response}");
                let _ = stdout.flush();
                continue;
            }
        };
        if request.get("method").and_then(Value::as_str) == Some("exit") {
            break;
        }
        let Some(id) = request.get("id").cloned() else {
            continue;
        };
        let method = request.get("method").and_then(Value::as_str).unwrap_or("");
        let params = request.get("params").cloned().unwrap_or(Value::Null);
        let response = match method {
            "initialize" => initialize_result(id, &params),
            "ping" => json!({ "jsonrpc": "2.0", "id": id, "result": {} }),
            "tools/list" => json!({ "jsonrpc": "2.0", "id": id, "result": { "tools": tool_definitions() } }),
            "tools/call" => {
                let name = params.get("name").and_then(Value::as_str).unwrap_or("");
                let arguments = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
                tool_result(id, call_tool(name, &arguments))
            }
            _ => error_response(id, -32601, "不支持的方法"),
        };
        let _ = writeln!(stdout, "{response}");
        let _ = stdout.flush();
    }
    eprintln!("[scrinium-mcp] bye");
    0
}

fn initialize_result(id: Value, params: &Value) -> Value {
    let version = params
        .get("protocolVersion")
        .and_then(Value::as_str)
        .unwrap_or(PROTOCOL_FALLBACK);
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "protocolVersion": version,
            "capabilities": { "tools": { "listChanged": false } },
            "serverInfo": {
                "name": "scrinium",
                "title": "Scrinium 本地文档库",
                "version": env!("CARGO_PKG_VERSION")
            },
            "instructions": "Scrinium 的本地文档检索工具。传入本机绝对路径文件夹，可列出文档、按关键词全文搜索、读取单个文档的文字。全部只读。支持 .txt/.md/.csv/.docx/.xlsx/.pptx 的文字层。"
        }
    })
}

fn tool_definitions() -> Value {
    json!([
        {
            "name": "scrinium_scan",
            "description": "扫描文件夹，返回文档清单（名称、路径、类型、大小、修改时间、文字预览）。",
            "inputSchema": {
                "type": "object",
                "properties": { "folder": { "type": "string", "description": "本机文件夹绝对路径" } },
                "required": ["folder"]
            }
        },
        {
            "name": "scrinium_search",
            "description": "在文件夹内按关键词做全文检索，命中的文档返回名称、路径和命中片段。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "folder": { "type": "string", "description": "本机文件夹绝对路径" },
                    "query": { "type": "string", "description": "要搜索的关键词" },
                    "limit": { "type": "integer", "description": "最多返回条数，默认 20" }
                },
                "required": ["folder", "query"]
            }
        },
        {
            "name": "scrinium_read",
            "description": "读取单个文档的文字层（docx/xlsx/pptx/txt 等），用于摘要或引用。",
            "inputSchema": {
                "type": "object",
                "properties": { "path": { "type": "string", "description": "文档绝对路径" } },
                "required": ["path"]
            }
        },
        {
            "name": "scrinium_apps",
            "description": "列出 Fangwork 下已识别的软件（名称、exe 路径、可处理的扩展名），用于判断某个文件该交给哪个软件打开。",
            "inputSchema": { "type": "object", "properties": {} }
        }
    ])
}

fn tool_result(id: Value, outcome: Result<String, String>) -> Value {
    match outcome {
        Ok(text) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "content": [{ "type": "text", "text": text }], "isError": false }
        }),
        Err(message) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": { "content": [{ "type": "text", "text": message }], "isError": true }
        }),
    }
}

fn error_response(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn call_tool(name: &str, arguments: &Value) -> Result<String, String> {
    match name {
        "scrinium_scan" => {
            let folder = arg_str(arguments, "folder")?;
            let dir = Path::new(&folder);
            if !dir.is_dir() {
                return Err(format!("不是有效文件夹：{folder}"));
            }
            let list = scan(dir);
            let rows: Vec<Value> = list
                .iter()
                .map(|item| {
                    json!({
                        "name": item.name,
                        "path": item.path,
                        "ext": item.ext,
                        "size": item.size,
                        "modified": item.modified,
                        "preview": item.preview
                    })
                })
                .collect();
            Ok(serde_json::to_string_pretty(&json!({ "count": rows.len(), "files": rows }))
                .unwrap_or_else(|_| "[]".to_string()))
        }
        "scrinium_search" => {
            let folder = arg_str(arguments, "folder")?;
            let query = arg_str(arguments, "query")?;
            let limit = arguments
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(20)
                .min(100) as usize;
            let dir = Path::new(&folder);
            if !dir.is_dir() {
                return Err(format!("不是有效文件夹：{folder}"));
            }
            let needle = query.to_lowercase();
            let mut hits = Vec::new();
            for item in scan(dir) {
                let text = extract_text(Path::new(&item.path));
                if let Some(position) = text.to_lowercase().find(&needle) {
                    let start = position.saturating_sub(30);
                    let snippet: String = text.chars().skip(start).take(120).collect();
                    hits.push(json!({
                        "name": item.name,
                        "path": item.path,
                        "ext": item.ext,
                        "snippet": snippet.replace('\n', " ")
                    }));
                    if hits.len() >= limit {
                        break;
                    }
                }
            }
            Ok(serde_json::to_string_pretty(&json!({ "query": query, "count": hits.len(), "hits": hits }))
                .unwrap_or_else(|_| "[]".to_string()))
        }
        "scrinium_read" => {
            let path = arg_str(arguments, "path")?;
            let file = Path::new(&path);
            if !file.is_file() {
                return Err(format!("文件不存在：{path}"));
            }
            Ok(extract_text(file))
        }
        "scrinium_apps" => {
            let list = crate::apps::discover();
            let rows: Vec<Value> = list
                .iter()
                .map(|item| {
                    json!({
                        "id": item.id,
                        "name": item.name,
                        "exe": item.exe,
                        "exts": item.exts
                    })
                })
                .collect();
            Ok(serde_json::to_string_pretty(&json!({ "count": rows.len(), "apps": rows }))
                .unwrap_or_else(|_| "[]".to_string()))
        }
        other => Err(format!("未知工具：{other}")),
    }
}

fn arg_str(arguments: &Value, key: &str) -> Result<String, String> {
    arguments
        .get(key)
        .and_then(Value::as_str)
        .map(|value| value.to_string())
        .ok_or_else(|| format!("缺少参数 {key}"))
}
