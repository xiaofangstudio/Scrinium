import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";

type Entry = {
  path: string;
  name: string;
  ext: string;
  size: number;
  modified: number;
  preview: string;
  chars: number;
};

const EXT_TONE: Record<string, string> = {
  docx: "word",
  txt: "text",
  md: "text",
  xlsx: "sheet",
  csv: "sheet",
  pptx: "slide",
  pdf: "pdf",
  png: "image",
  jpg: "image",
  svg: "image",
};

function sizeText(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function dateText(seconds: number): string {
  if (!seconds) return "—";
  const date = new Date(seconds * 1000);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const RECENT_KEY = "scrinium.folders.v1";

function termsOf(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function highlight(text: string, query: string) {
  const terms = termsOf(query);
  if (terms.length === 0 || !text) return text;
  const escaped = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(${escaped.join("|")})`, "gi");
  const parts: Array<import("react").ReactNode> = [];
  let cursor = 0;
  let index = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(
      <mark key={`m${index++}`} className="hit">
        {match[0]}
      </mark>,
    );
    cursor = start + match[0].length;
    if (parts.length > 400) break;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

function loadRecent(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, 6) : [];
  } catch {
    return [];
  }
}

function saveRecent(list: string[]): void {
  try {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 6)));
  } catch {
    /* 本地存储写满时不影响使用 */
  }
}

export default function App() {
  const [folder, setFolder] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<"all" | "doc" | "sheet" | "slide" | "pdf" | "other">("all");
  const [sortKey, setSortKey] = useState<"time" | "name" | "size" | "chars">("time");
  const [sortDesc, setSortDesc] = useState(true);
  const [activePath, setActivePath] = useState("");
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [recent, setRecent] = useState<string[]>(() => loadRecent());
  const [dropping, setDropping] = useState(false);
  const [hitIndex, setHitIndex] = useState(0);
  const [hitCount, setHitCount] = useState(0);
  const [deepHits, setDeepHits] = useState<Set<string> | null>(null);
  const noticeTimer = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const moveRef = useRef<(step: number) => void>(() => {});
  const openRef = useRef<() => void>(() => {});

  const say = useCallback((text: string) => {
    setNotice(text);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 2600);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && /^(INPUT|TEXTAREA)$/.test(target.tagName);
      if (event.key === "/" && !typing) {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (event.key === "Escape") {
        if (typing && target === searchRef.current) {
          setQuery("");
        }
        (target as HTMLElement | null)?.blur?.();
        return;
      }
      if (typing) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        moveRef.current(event.key === "ArrowDown" ? 1 : -1);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        openRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const scanFolder = useCallback(
    async (target: string) => {
      setBusy(true);
      try {
        const list = await invoke<Entry[]>("scan_folder", { path: target });
        const root = /[^\\/]+\.[^\\/]{1,8}$/.test(target) ? target.replace(/[\\/][^\\/]+$/, "") : target;
        setEntries(list);
        setFolder(root);
        setActivePath("");
        setPreview("");
        setRecent((previous) => {
          const next = [root, ...previous.filter((item) => item !== root)].slice(0, 6);
          saveRecent(next);
          return next;
        });
        say(`已收录 ${list.length} 个文档`);
      } catch (error) {
        say(`读取失败：${String(error)}`);
      } finally {
        setBusy(false);
      }
    },
    [say],
  );

  const pickFolder = useCallback(async () => {
    const picked = await openDialog({ directory: true, multiple: false, title: "选择要收录的文件夹" });
    if (typeof picked === "string" && picked) await scanFolder(picked);
  }, [scanFolder]);

  const KINDS = useMemo(
    () => [
      { key: "all", label: "全部" },
      { key: "doc", label: "文档" },
      { key: "sheet", label: "表格" },
      { key: "slide", label: "演示" },
      { key: "pdf", label: "PDF" },
      { key: "other", label: "其他" },
    ] as const,
    [],
  );

  const kindOf = (ext: string): string => {
    if (["doc", "docx", "txt", "md", "rtf"].includes(ext)) return "doc";
    if (["xls", "xlsx", "csv"].includes(ext)) return "sheet";
    if (["ppt", "pptx"].includes(ext)) return "slide";
    if (ext === "pdf") return "pdf";
    return "other";
  };

  const filtered = useMemo(() => {
    const terms = termsOf(query);
    const rows = entries.filter((item) => {
      if (kind !== "all" && kindOf(item.ext) !== kind) return false;
      if (terms.length === 0) return true;
      const name = item.name.toLowerCase();
      const ext = item.ext.toLowerCase();
      const byName = terms.every((term) => name.includes(term) || ext.includes(term));
      if (byName) return true;
      if (deepHits) return deepHits.has(item.path);
      const body = item.preview.toLowerCase();
      return terms.every((term) => body.includes(term));
    });
    const compare = (a: Entry, b: Entry) => {
      if (sortKey === "name") return a.name.localeCompare(b.name, "zh-Hans-CN");
      if (sortKey === "size") return a.size - b.size;
      if (sortKey === "chars") return a.chars - b.chars;
      return a.modified - b.modified;
    };
    const sorted = [...rows].sort((a, b) => (sortDesc ? compare(b, a) : compare(a, b)));
    return sorted;
  }, [deepHits, entries, kind, query, sortDesc, sortKey]);

  useEffect(() => {
    const terms = termsOf(query);
    if (terms.length === 0 || entries.length === 0) {
      setDeepHits(null);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      invoke<string[]>("search_texts", { paths: entries.slice(0, 2000).map((item) => item.path), terms })
        .then((hits) => {
          if (alive) setDeepHits(new Set(hits));
        })
        .catch(() => {
          if (alive) setDeepHits(null);
        });
    }, 260);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [entries, query]);

  const toggleSort = useCallback((key: "time" | "name" | "size" | "chars") => {
    setSortKey((previous) => {
      if (previous === key) {
        setSortDesc((desc) => !desc);
        return previous;
      }
      setSortDesc(key !== "name");
      return key;
    });
  }, []);

  const sortLabel = useMemo(() => {
    const names: Record<string, string> = { time: "修改时间", name: "名称", size: "大小", chars: "字数" };
    return `${names[sortKey]}${sortDesc ? "↓" : "↑"}`;
  }, [sortDesc, sortKey]);

  const selectEntry = useCallback(async (entry: Entry) => {
    setActivePath(entry.path);
    setPreview(entry.preview);
    try {
      const text = await invoke<string>("read_text", { path: entry.path });
      setPreview(text.trim() || "（这份文档没有可读的文字层，可能是扫描件或纯图片）");
    } catch (error) {
      setPreview(`读取失败：${String(error)}`);
    }
  }, []);

  const active = useMemo(() => entries.find((item) => item.path === activePath) ?? null, [entries, activePath]);

  const openActive = useCallback(async () => {
    if (!active) return;
    try {
      await invoke("open_path", { path: active.path });
    } catch (error) {
      say(`打开失败：${String(error)}`);
    }
  }, [active, say]);

  const revealActive = useCallback(async () => {
    if (!active) return;
    try {
      await invoke("reveal_path", { path: active.path });
    } catch (error) {
      say(`定位失败：${String(error)}`);
    }
  }, [active, say]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let gone = false;
    getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter" || payload.type === "over") {
          setDropping(true);
        } else if (payload.type === "drop") {
          setDropping(false);
          const target = payload.paths[0];
          if (target) void scanFolder(target);
        } else {
          setDropping(false);
        }
      })
      .then((fn) => {
        if (gone) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* 浏览器预览下没有拖拽事件，忽略即可 */
      });
    return () => {
      gone = true;
      unlisten?.();
    };
  }, [scanFolder]);

  const moveActive = useCallback(
    (step: number) => {
      if (filtered.length === 0) return;
      const index = filtered.findIndex((item) => item.path === activePath);
      const next = index === -1 ? (step > 0 ? 0 : filtered.length - 1) : Math.min(filtered.length - 1, Math.max(0, index + step));
      if (filtered[next]) selectEntry(filtered[next]);
    },
    [activePath, filtered, selectEntry],
  );

  const exportList = useCallback(async (fixedPath?: string) => {
    if (filtered.length === 0) {
      say("当前没有可导出的文档");
      return;
    }
    const target =
      fixedPath ??
      (await saveDialog({
        title: "导出台账",
        defaultPath: `scrinium-${folder.split(/[\\/]/).filter(Boolean).pop() ?? "全部"}.md`,
        filters: [{ name: "Markdown", extensions: ["md"] }],
      }));
    if (typeof target !== "string" || !target) return;
    const title = query.trim() ? `# Scrinium 台账 · 关键词「${query.trim()}」` : "# Scrinium 台账";
    const lines = [
      title,
      "",
      `- 目录：${folder}`,
      `- 数量：${filtered.length} 份 · 共 ${filtered.reduce((sum, item) => sum + item.chars, 0).toLocaleString()} 字`,
      "",
      "| 名称 | 类型 | 大小 | 修改时间 | 字数 |",
      "| --- | --- | --- | --- | --- |",
      ...filtered.map(
        (item) =>
          `| ${item.name.replace(/\|/g, "\\|")} | ${item.ext.toUpperCase()} | ${sizeText(item.size)} | ${dateText(item.modified)} | ${item.chars} |`,
      ),
    ];
    try {
      await invoke("write_text", { path: target, content: lines.join("\n") });
      say(`台账已导出：${target.split(/[\\/]/).pop()}`);
    } catch (error) {
      say(`导出失败：${String(error)}`);
    }
  }, [filtered, folder, query, say]);

  useEffect(() => {
    (window as unknown as Record<string, unknown>).__scrinium = {
      scan: (path: string) => scanFolder(path),
      entries: () => entries,
      setQuery: (value: string) => setQuery(value),
      filtered: () => filtered.map((item) => item.name),
      select: (index: number) => (filtered[index] ? selectEntry(filtered[index]) : false),
      preview: () => preview,
      folder: () => folder,
      kind: (value: "all" | "doc" | "sheet" | "slide" | "pdf" | "other") => setKind(value),
      sort: (value: "time" | "name" | "size" | "chars") => toggleSort(value),
      open: () => openActive(),
      exportList: (path?: string) => exportList(path),
      move: (step: number) => moveActive(step),
    };
  }, [entries, exportList, filtered, folder, moveActive, openActive, preview, scanFolder, selectEntry, toggleSort]);

  const totalChars = useMemo(() => entries.reduce((sum, item) => sum + item.chars, 0), [entries]);

  useEffect(() => {
    setHitIndex(0);
  }, [query, activePath]);

  useEffect(() => {
    const marks = Array.from(document.querySelectorAll<HTMLElement>(".preview-text mark.hit"));
    setHitCount(marks.length);
    marks.forEach((node, index) => node.classList.toggle("current", index === hitIndex));
    const current = marks[hitIndex];
    if (current) current.scrollIntoView({ block: "center" });
  }, [preview, query, hitIndex]);

  const stepHit = useCallback(
    (step: number) => {
      setHitIndex((previous) => {
        if (hitCount === 0) return 0;
        return (previous + step + hitCount) % hitCount;
      });
    },
    [hitCount],
  );

  moveRef.current = moveActive;
  openRef.current = openActive;

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden>
            <span />
            <span />
            <span />
          </span>
          <div>
            <div className="brand-name">Scrinium</div>
            <div className="brand-sub">本地文档库 · 小方工作室</div>
          </div>
        </div>

        <div className="topbar-actions">
          <button className="primary" onClick={pickFolder} disabled={busy}>
            {busy ? "读取中…" : folder ? "换个文件夹" : "选择文件夹"}
          </button>
          <label className="search">
            <span aria-hidden>⌕</span>
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="按文件名、类型或正文片段筛选，空格分隔多个词"
              spellCheck={false}
            />
            {query ? (
              <button className="search-clear" onClick={() => setQuery("")} title="清空">
                ×
              </button>
            ) : null}
          </label>
        </div>
      </header>

      <div className="folder-line">
        <span className="folder-path" title={folder || "还没有选择文件夹"}>
          {folder || "还没有选择文件夹"}
        </span>
        <span className="folder-stats">
          {entries.length} 个文档 · 约 {totalChars.toLocaleString()} 字
          {folder ? (
            <button className="refresh" onClick={() => scanFolder(folder)} disabled={busy} title="重新扫描当前文件夹">
              刷新
            </button>
          ) : null}
        </span>
      </div>

      <div className="toolbar">
        <div className="chips" role="tablist" aria-label="按类型筛选">
          {KINDS.map((item) => (
            <button
              key={item.key}
              className={`chip${kind === item.key ? " active" : ""}`}
              onClick={() => setKind(item.key)}
              role="tab"
              aria-selected={kind === item.key}
            >
              {item.label}
              <span className="chip-count">
                {item.key === "all" ? entries.length : entries.filter((entry) => kindOf(entry.ext) === item.key).length}
              </span>
            </button>
          ))}
        </div>
        <div className="toolbar-right">
          <button className="sort" onClick={() => exportList()} title="把当前列表导出为 Markdown 台账">
            导出台账
          </button>
          <button className="sort" onClick={() => setSortDesc((desc) => !desc)} title="切换升序 / 降序">
            {sortLabel}
          </button>
        </div>
      </div>

      <main className="body">
        <section className="list" aria-label="文档列表">
          <div className="list-head">
            {([
              ["name", "名称"],
              ["kind", "类型"],
              ["size", "大小"],
              ["time", "修改时间"],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                className={`head-cell${sortKey === key ? " sorted" : ""}`}
                onClick={() => key !== "kind" && toggleSort(key as "name" | "size" | "time")}
                disabled={key === "kind"}
                title={key === "kind" ? "类型由扩展名决定" : "按这一列排序"}
              >
                {label}
                {sortKey === key ? <span className="head-arrow">{sortDesc ? "↓" : "↑"}</span> : null}
              </button>
            ))}
          </div>
          <div className="list-body">
            {filtered.length === 0 ? (
              <div className="empty">
                <strong>{entries.length === 0 ? "先选一个文件夹" : "没有匹配的文档"}</strong>
                <p>
                  {entries.length === 0
                    ? "Scrinium 只读你选的目录，收录 docx / xlsx / pptx / txt / csv 等文档，按修改时间倒序排列。"
                    : "换个关键词，或者清空筛选看全部。"}
                </p>
                {entries.length === 0 ? (
                  <>
                    <button className="ghost" onClick={pickFolder}>
                      选择文件夹
                    </button>
                    {recent.length > 0 ? (
                      <div className="recent">
                        <span className="recent-label">最近收录</span>
                        {recent.map((item) => (
                          <button key={item} className="recent-item" onClick={() => scanFolder(item)} title={item}>
                            {item.split(/[\\/]/).filter(Boolean).pop() ?? item}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            ) : (
              filtered.map((item) => (
                <button
                  key={item.path}
                  className={`row${item.path === activePath ? " active" : ""}`}
                  onClick={() => selectEntry(item)}
                  onDoubleClick={openActive}
                  title={item.path}
                >
                  <span className="row-name">
                    <span className={`ext ${EXT_TONE[item.ext] ?? "other"}`}>{item.ext || "?"}</span>
                    <span className="name-text">{item.name}</span>
                  </span>
                  <span className="row-type">{item.ext.toUpperCase()}</span>
                  <span className="row-size">{sizeText(item.size)}</span>
                  <span className="row-date">{dateText(item.modified)}</span>
                </button>
              ))
            )}
          </div>
        </section>

        <aside className="preview" aria-label="文档预览">
          {active ? (
            <>
              <header className="preview-head">
                <div className="preview-title" title={active.name}>
                  {active.name}
                </div>
                <div className="preview-meta">
                  {active.ext.toUpperCase()} · {sizeText(active.size)} · {active.chars.toLocaleString()} 字
                </div>
                <div className="preview-actions">
                  {hitCount > 0 ? (
                    <span className="hit-nav">
                      <button className="ghost small" onClick={() => stepHit(-1)} title="上一处命中">
                        ↑
                      </button>
                      <span className="hit-count">
                        {hitIndex + 1}/{hitCount}
                      </span>
                      <button className="ghost small" onClick={() => stepHit(1)} title="下一处命中">
                        ↓
                      </button>
                    </span>
                  ) : null}
                  <button className="primary small" onClick={openActive}>
                    用系统程序打开
                  </button>
                  <button className="ghost small" onClick={revealActive}>
                    在文件夹中显示
                  </button>
                </div>
              </header>
              <div className="preview-text">{highlight(preview, query)}</div>
            </>
          ) : (
            <div className="preview-empty">
              <span>选中左侧文档</span>
              <span>这里显示文字层，扫描件没有文字层时只显示提示。</span>
            </div>
          )}
        </aside>
      </main>

      {notice ? <div className="notice">{notice}</div> : null}
      {dropping ? (
        <div className="drop-veil">
          <div className="drop-box">松手收录这个文件夹</div>
        </div>
      ) : null}
    </div>
  );
}
