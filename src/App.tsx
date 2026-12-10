import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import DOMPurify from "dompurify";
import { marked } from "marked";

type Entry = {
  path: string;
  name: string;
  ext: string;
  size: number;
  modified: number;
  preview: string;
  chars: number;
};

type Hit = { path: string; line: number; text: string };

type AppInfo = {
  id: string;
  name: string;
  exe: string;
  exts: string[];
  ready: boolean;
};

const EXT_TONE: Record<string, string> = {  docx: "word",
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
const PIN_KEY = "scrinium.pinned-folders.v1";
const QUERY_KEY = "scrinium.queries.v1";

function loadQueries(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(QUERY_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length >= 2).slice(0, 6);
  } catch {
    return [];
  }
}

function saveQueries(next: string[]) {
  try {
    localStorage.setItem(QUERY_KEY, JSON.stringify(next));
  } catch {
    // 存储不可用时只影响历史记录，不影响搜索
  }
}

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

function renderMarkdown(text: string): string {
  const html = marked.parse(text, { gfm: true, breaks: false, async: false }) as string;
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
}

const PINS_KEY = "scrinium.pins.v1";
const TAGS_KEY = "scrinium.tags.v1";
const FOLDER_KEY = "scrinium.folder.v1";
const VIEW_KEY = "scrinium.view.v1";
const ACTIVE_KEY = "scrinium.active.v1";

type KindKey = "all" | "doc" | "sheet" | "slide" | "pdf" | "image" | "pin" | "other";
type SortKey = "time" | "name" | "size" | "chars";

const OPENWITH_KEY = "scrinium.openwith.v1";

function loadOpenPrefs(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(OPENWITH_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function saveOpenPrefs(value: Record<string, string>): void {
  try {
    window.localStorage.setItem(OPENWITH_KEY, JSON.stringify(value));
  } catch {
    /* 忽略本地存储异常 */
  }
}

function loadView(): { kind: KindKey; sortKey: SortKey; sortDesc: boolean } {
  const fallback = { kind: "all" as KindKey, sortKey: "time" as SortKey, sortDesc: true };
  try {
    const raw = window.localStorage.getItem(VIEW_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<{ kind: KindKey; sortKey: SortKey; sortDesc: boolean }>;
    const kind = ["all", "doc", "sheet", "slide", "pdf", "image", "pin", "other"].includes(String(parsed.kind))
      ? (parsed.kind as KindKey)
      : fallback.kind;
    const sortKey = ["time", "name", "size", "chars"].includes(String(parsed.sortKey))
      ? (parsed.sortKey as SortKey)
      : fallback.sortKey;
    return { kind, sortKey, sortDesc: typeof parsed.sortDesc === "boolean" ? parsed.sortDesc : true };
  } catch {
    return fallback;
  }
}

function saveView(value: { kind: KindKey; sortKey: SortKey; sortDesc: boolean }): void {
  try {
    window.localStorage.setItem(VIEW_KEY, JSON.stringify(value));
  } catch {
    /* 忽略本地存储异常 */
  }
}

function loadFolder(): string {
  try {
    return window.localStorage.getItem(FOLDER_KEY) ?? "";
  } catch {
    return "";
  }
}

function loadTags(): Record<string, string[]> {
  try {
    const raw = window.localStorage.getItem(TAGS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, string[]> = {};
    for (const [path, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(value)) continue;
      const list = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
      if (list.length > 0) out[path] = list.slice(0, 8);
    }
    return out;
  } catch {
    return {};
  }
}

function saveTags(value: Record<string, string[]>): void {
  try {
    window.localStorage.setItem(TAGS_KEY, JSON.stringify(value));
  } catch {
    /* 忽略本地存储异常 */
  }
}

function loadPins(): Set<string> {
  try {
    const raw = window.localStorage.getItem(PINS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

function savePins(value: Set<string>): void {
  try {
    window.localStorage.setItem(PINS_KEY, JSON.stringify(Array.from(value).slice(0, 200)));
  } catch {
    /* 忽略本地存储异常 */
  }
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
  const [queryHistory, setQueryHistory] = useState<string[]>(loadQueries);
  const [kind, setKind] = useState<KindKey>(() => loadView().kind);
  const [sortKey, setSortKey] = useState<SortKey>(() => loadView().sortKey);
  const [sortDesc, setSortDesc] = useState(() => loadView().sortDesc);
  const [activePath, setActivePath] = useState("");
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [recent, setRecent] = useState<string[]>(() => loadRecent());
  const [pinned, setPinned] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(PIN_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, 6) : [];
    } catch {
      return [];
    }
  });
  const orderedRecent = useMemo(() => {
    const pinnedSet = new Set(pinned);
    const head = pinned.filter((item) => recent.includes(item));
    const tail = recent.filter((item) => !pinnedSet.has(item));
    return [...head, ...tail];
  }, [pinned, recent]);
  const toggleFolderPin = (path: string) => {
    setPinned((current) => {
      const next = current.includes(path) ? current.filter((item) => item !== path) : [path, ...current].slice(0, 6);
      try {
        window.localStorage.setItem(PIN_KEY, JSON.stringify(next));
      } catch {
        // 本地存储不可用时只在本次会话生效
      }
      return next;
    });
  };
  const [dropping, setDropping] = useState(false);
  const [hitIndex, setHitIndex] = useState(0);
  const [hitCount, setHitCount] = useState(0);
  const [deepHits, setDeepHits] = useState<Set<string> | null>(null);
  const [hits, setHits] = useState<Hit[]>([]);
  const [mdMode, setMdMode] = useState<"doc" | "raw">("doc");
  const [pins, setPins] = useState<Set<string>>(() => loadPins());
  const [tags, setTags] = useState<Record<string, string[]>>(() => loadTags());
  const [tagInput, setTagInput] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchTag, setBatchTag] = useState("");
  const [dirFilter, setDirFilter] = useState<string>(() => {
    try {
      return window.localStorage.getItem("scrinium.dir.v1") ?? "";
    } catch {
      return "";
    }
  });
  const [apps, setApps] = useState<AppInfo[]>([]);
  const [picker, setPicker] = useState(false);
  const [showApps, setShowApps] = useState(false);
  const [dupesOpen, setDupesOpen] = useState(false);
  const [prefs, setPrefs] = useState<Record<string, string>>(() => loadOpenPrefs());
  const [pendingOpen, setPendingOpen] = useState("");
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    try {
      const saved = window.localStorage.getItem("scrinium.theme.v1");
      if (saved === "dark" || saved === "light") return saved;
    } catch {
      /* 忽略 */
    }
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });
  const noticeTimer = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const moveRef = useRef<(step: number) => void>(() => {});
  const openRef = useRef<() => void>(() => {});
  const activePathRef = useRef("");
  const folderRef = useRef("");
  const say = useCallback((text: string) => {
    setNotice(text);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 2600);
  }, []);

  const rememberQuery = useCallback((value: string) => {
    const next = value.trim();
    if (next.length < 2) return;
    setQueryHistory((current) => {
      const updated = [next, ...current.filter((item) => item !== next)].slice(0, 6);
      saveQueries(updated);
      return updated;
    });
  }, []);

  const clearQueryHistory = () => {
    setQueryHistory([]);
    saveQueries([]);
  };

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
        const keep = activePathRef.current;
        if (!keep || !list.some((item) => item.path === keep)) {
          setActivePath("");
          setPreview("");
        }
        setRecent((previous) => {
          const next = [root, ...previous.filter((item) => item !== root)].slice(0, 6);
          saveRecent(next);
          return next;
        });
        try {
          window.localStorage.setItem(FOLDER_KEY, root);
        } catch {
          /* 忽略本地存储异常 */
        }
        await invoke("watch_folder", { path: root }).catch(() => undefined);
        say(`已收录 ${list.length} 个文档`);
      } catch (error) {
        say(`读取失败：${String(error)}`);
      } finally {
        setBusy(false);
      }
    },
    [say],
  );

  useEffect(() => {
    invoke<AppInfo[]>("sibling_apps")
      .then((list) => setApps(list))
      .catch(() => undefined);
    invoke<string | null>("take_open_request")
      .then((target) => {
        if (!target) return;
        setPendingOpen(target);
        void scanFolder(target.replace(/[\\/][^\\/]+$/, ""));
      })
      .catch(() => undefined);
  }, [scanFolder]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem("scrinium.theme.v1", theme);
    } catch {
      /* 忽略 */
    }
  }, [theme]);

  useEffect(() => {
    saveView({ kind, sortKey, sortDesc });
  }, [kind, sortDesc, sortKey]);

  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const last = loadFolder();
    if (last) void scanFolder(last);
  }, [scanFolder]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let timer = 0;
    let gone = false;
    listen("scrinium://changed", () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const current = folderRef.current;
        if (current) void scanFolder(current);
      }, 700);
    })
      .then((fn) => {
        if (gone) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      window.clearTimeout(timer);
      unlisten?.();
    };
  }, [scanFolder]);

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
      { key: "image", label: "图片" },
      { key: "other", label: "其他" },
      { key: "pin", label: "收藏" },
    ] as const,
    [],
  );

  const relDir = useCallback(
    (path: string): string => {
      if (!folder) return "";
      const root = folder.replace(/[\\/]+$/, "");
      if (!path.startsWith(root)) return "";
      const rest = path.slice(root.length).replace(/^[\\/]+/, "");
      const cut = Math.max(rest.lastIndexOf("\\"), rest.lastIndexOf("/"));
      return cut > 0 ? rest.slice(0, cut).replace(/[\\/]/g, " / ") : "";
    },
    [folder],
  );

  const kindOf = (ext: string): string => {
    if (["doc", "docx", "txt", "md", "rtf"].includes(ext)) return "doc";
    if (["xls", "xlsx", "csv"].includes(ext)) return "sheet";
    if (["ppt", "pptx"].includes(ext)) return "slide";
    if (ext === "pdf") return "pdf";
    if (["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "tif", "tiff"].includes(ext)) return "image";
    return "other";
  };

  const filtered = useMemo(() => {
    const terms = termsOf(query);
    const rows = entries.filter((item) => {
      if (kind === "pin") {
        if (!pins.has(item.path)) return false;
      } else if (kind !== "all" && kindOf(item.ext) !== kind) {
        return false;
      }
      if (dirFilter) {
        const dir = relDir(item.path);
        if (dir !== dirFilter && !dir.startsWith(`${dirFilter} / `)) return false;
      }
      if (tagFilter && !(tags[item.path] ?? []).includes(tagFilter)) return false;
      if (terms.length === 0) return true;
      const name = item.name.toLowerCase();
      const ext = item.ext.toLowerCase();
      const dir = relDir(item.path).toLowerCase();
      const byName = terms.every((term) => name.includes(term) || ext.includes(term) || dir.includes(term));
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
  }, [deepHits, dirFilter, entries, kind, pins, query, relDir, sortDesc, sortKey, tagFilter, tags]);

  const tree = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of entries) {
      const dir = relDir(item.path);
      if (!dir) continue;
      const parts = dir.split(" / ");
      for (let depth = 1; depth <= parts.length; depth += 1) {
        const key = parts.slice(0, depth).join(" / ");
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0], "zh-Hans-CN"));
  }, [entries, relDir]);

  const pickDir = useCallback((dir: string) => {
    setDirFilter(dir);
    try {
      if (dir) window.localStorage.setItem("scrinium.dir.v1", dir);
      else window.localStorage.removeItem("scrinium.dir.v1");
    } catch {
      // 忽略存储失败
    }
  }, []);

  useEffect(() => {
    if (!dirFilter) return;
    if (tree.some(([key]) => key === dirFilter)) return;
    setDirFilter("");
  }, [dirFilter, tree]);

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

  useEffect(() => {
    const terms = termsOf(query);
    if (terms.length === 0 || entries.length === 0) {
      setHits([]);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(() => {
      invoke<Hit[]>("search_hits", { paths: entries.slice(0, 2000).map((item) => item.path), terms, limit: 24 })
        .then((rows) => {
          if (alive) setHits(rows);
        })
        .catch(() => {
          if (alive) setHits([]);
        });
    }, 320);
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

  const duplicateGroups = useMemo(() => {
    const groups = new Map<string, Entry[]>();
    entries.forEach((entry) => {
      const key = `${entry.name.toLowerCase()}|${entry.size}`;
      const list = groups.get(key) ?? [];
      list.push(entry);
      groups.set(key, list);
    });
    return [...groups.values()]
      .filter((group) => group.length > 1)
      .sort((a, b) => b.length - a.length || b[0].size - a[0].size);
  }, [entries]);

  const sizeText = (bytes: number) => {
    if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${bytes} B`;
  };

  useEffect(() => {
    if (filtered.length === 0) return;
    if (activePath && filtered.some((item) => item.path === activePath)) return;
    void selectEntry(filtered[0]);
  }, [filtered, activePath, selectEntry]);

  const launchWith = useCallback(
    async (app: AppInfo) => {
      if (!active) return;
      try {
        await invoke("open_with", { exe: app.exe, path: active.path });
        const next = { ...prefs, [active.ext]: app.id };
        setPrefs(next);
        saveOpenPrefs(next);
        setPicker(false);
        say(`已用 ${app.name} 打开`);
      } catch (error) {
        say(`打开失败：${String(error)}`);
      }
    },
    [active, prefs, say],
  );

  useEffect(() => {
    if (!pendingOpen || entries.length === 0) return;
    const hit = entries.find((item) => item.path === pendingOpen);
    if (hit) {
      void selectEntry(hit);
      setPendingOpen("");
    }
  }, [entries, pendingOpen, selectEntry]);

  useEffect(() => {
    if (activePath || entries.length === 0) return;
    let remembered = "";
    try {
      remembered = window.localStorage.getItem(ACTIVE_KEY) ?? "";
    } catch {
      remembered = "";
    }
    const back = remembered ? entries.find((item) => item.path === remembered) : undefined;
    if (back) void selectEntry(back);
  }, [activePath, entries, selectEntry]);


  const openActive = useCallback(async () => {
    if (!active) return;
    try {
      await invoke("open_path", { path: active.path });
    } catch (error) {
      say(`打开失败：${String(error)}`);
    }
  }, [active, say]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        Boolean(target) &&
        (target!.tagName === "INPUT" || target!.tagName === "TEXTAREA" || target!.isContentEditable);

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }
      if (event.key === "Escape") {
        setShowApps(false);
        setPicker(false);
        if (typing) (target as HTMLInputElement).blur();
        return;
      }
      if (typing) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (filtered.length === 0) return;
        event.preventDefault();
        const index = filtered.findIndex((item) => item.path === activePath);
        const next =
          event.key === "ArrowDown"
            ? Math.min(filtered.length - 1, index + 1)
            : Math.max(0, index <= 0 ? 0 : index - 1);
        void selectEntry(filtered[next]);
        return;
      }
      if (event.key === "Enter") {
        void openActive();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activePath, filtered, openActive, selectEntry]);

  useEffect(() => {
    const row = document.querySelector(".list-body .row.active");
    row?.scrollIntoView({ block: "nearest" });
  }, [activePath, filtered]);

  const revealActive = useCallback(async () => {
    if (!active) return;
    try {
      await invoke("reveal_path", { path: active.path });
    } catch (error) {
      say(`定位失败：${String(error)}`);
    }
  }, [active, say]);

  const copyText = useCallback(
    async (text: string, label: string) => {
      try {
        await invoke("copy_text", { text });
        say(`${label}已复制`);
      } catch (error) {
        say(`复制失败：${String(error)}`);
      }
    },
    [say],
  );

  useEffect(() => {
    if (!activePath) return;
    try {
      window.localStorage.setItem(ACTIVE_KEY, activePath);
    } catch {
      /* 忽略本地存储异常 */
    }
  }, [activePath]);

  const togglePin = useCallback((path: string) => {
    setPins((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      savePins(next);
      return next;
    });
  }, []);

  const addTag = useCallback((path: string, raw: string) => {
    const name = raw.trim().replace(/\s+/g, " ").slice(0, 16);
    if (!name) return;
    setTags((previous) => {
      const list = previous[path] ?? [];
      if (list.includes(name)) return previous;
      const next = { ...previous, [path]: [...list, name].slice(0, 8) };
      saveTags(next);
      return next;
    });
  }, []);

  const dropTag = useCallback((path: string, name: string) => {
    setTags((previous) => {
      const list = (previous[path] ?? []).filter((item) => item !== name);
      const next = { ...previous };
      if (list.length > 0) next[path] = list;
      else delete next[path];
      saveTags(next);
      return next;
    });
  }, []);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of entries) {
      for (const name of tags[item.path] ?? []) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-Hans-CN"));
  }, [entries, tags]);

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

  const exportSheet = useCallback(async (fixedPath?: string) => {
    if (filtered.length === 0) {
      say("当前没有可导出的文档");
      return;
    }
    const target = fixedPath ?? (await saveDialog({
      title: "导出表格台账",
      defaultPath: `scrinium-${folder.split(/[\\/]/).filter(Boolean).pop() ?? "全部"}.xlsx`,
      filters: [{ name: "Excel 工作簿", extensions: ["xlsx"] }],
    }));
    if (typeof target !== "string" || !target) return;
    const headers = ["名称", "类型", "大小", "字数", "修改时间", "目录", "标签", "置顶"];
    const rows = filtered.map((item) => [
      item.name,
      item.ext.toUpperCase(),
      sizeText(item.size),
      String(item.chars),
      dateText(item.modified),
      relDir(item.path) || "根目录",
      (tags[item.path] ?? []).join(" / "),
      pins.has(item.path) ? "是" : "",
    ]);
    try {
      await invoke("export_xlsx", { path: target, headers, rows });
      say(`表格台账已导出：${target.split(/[\\/]/).pop()}`);
    } catch (error) {
      say(`导出失败：${String(error)}`);
    }
  }, [filtered, folder, pins, relDir, say, tags]);

  useEffect(() => {
    (window as unknown as Record<string, unknown>).__scrinium = {
      scan: (path: string) => scanFolder(path),
      entries: () => entries,
      setQuery: (value: string) => setQuery(value),
      filtered: () => filtered.map((item) => item.name),
      select: (index: number) => (filtered[index] ? selectEntry(filtered[index]) : false),
      selectName: (name: string) => {
        const hit = entries.find((item) => item.name === name);
        if (hit) selectEntry(hit);
        return Boolean(hit);
      },
      preview: () => preview,
      folder: () => folder,
      kind: (value: "all" | "doc" | "sheet" | "slide" | "pdf" | "image" | "pin" | "other") => setKind(value),
      pin: (path?: string) => {
        const target = path ?? activePath;
        if (target) togglePin(target);
        return target;
      },
      pins: () => Array.from(pins),
      sort: (value: "time" | "name" | "size" | "chars") => toggleSort(value),
      open: () => openActive(),
      exportList: (path?: string) => exportList(path),
      exportSheet: (path?: string) => exportSheet(path),
      move: (step: number) => moveActive(step),
    };
  }, [entries, exportList, filtered, folder, moveActive, openActive, pins, preview, scanFolder, selectEntry, togglePin, toggleSort]);

  const totalChars = useMemo(() => entries.reduce((sum, item) => sum + item.chars, 0), [entries]);
  const overview = useMemo(() => {
    const byExt = new Map<string, { count: number; chars: number; bytes: number }>();
    let bytes = 0;
    for (const entry of entries) {
      bytes += entry.size;
      const key = entry.ext || "无扩展名";
      const slot = byExt.get(key) ?? { count: 0, chars: 0, bytes: 0 };
      slot.count += 1;
      slot.chars += entry.chars;
      slot.bytes += entry.size;
      byExt.set(key, slot);
    }
    const kinds = Array.from(byExt.entries())
      .sort((a, b) => b[1].count - a[1].count || b[1].bytes - a[1].bytes)
      .slice(0, 6);
    const heaviest = entries.slice().sort((a, b) => b.size - a.size).slice(0, 3);
    const newest = entries.slice().sort((a, b) => b.modified - a.modified)[0] ?? null;
    return { bytes, kinds, heaviest, newest };
  }, [entries]);
  const copyOverview = () => {
    const lines = [
      `Scrinium 概览 · ${folder || "未选择文件夹"}`,
      `- 文档 ${entries.length} 份，共 ${sizeText(overview.bytes)}，约 ${totalChars.toLocaleString()} 字`,
      `- 类型：${overview.kinds.map(([ext, item]) => `${ext} ${item.count}`).join(" / ") || "—"}`,
      `- 最大：${overview.heaviest.map((item) => `${item.name} ${sizeText(item.size)}`).join(" / ") || "—"}`,
      `- 最近更新：${overview.newest ? `${overview.newest.name} ${dateText(overview.newest.modified)}` : "—"}`,
    ];
    void copyText(lines.join("\r\n"), "概览");
  };


  useEffect(() => {
    setHitIndex(0);
    setMdMode("doc");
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

  const mdHtml = useMemo(
    () => (active?.ext === "md" && mdMode === "doc" ? renderMarkdown(preview) : ""),
    [active?.ext, mdMode, preview],
  );

  const preferredApp = useMemo(
    () => (active ? apps.find((item) => prefs[active.ext] === item.id) ?? null : null),
    [active, apps, prefs],
  );
  const recommendedApps = useMemo(
    () => (active ? apps.filter((item) => item.exts.includes(active.ext)) : []),
    [active, apps],
  );
  const otherApps = useMemo(() => {
    const picked = new Set(recommendedApps.map((item) => item.id));
    return apps.filter((item) => !picked.has(item.id));
  }, [apps, recommendedApps]);

  moveRef.current = moveActive;
  openRef.current = openActive;
  activePathRef.current = activePath;
  folderRef.current = folder;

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
          <button className="ghost" onClick={() => setShowApps(true)} title="看看 Scrinium 认出了哪些软件">
            联动 {apps.length}
          </button>
          <button
            className="ghost theme-btn"
            onClick={() => setTheme((value) => (value === "dark" ? "light" : "dark"))}
            title={theme === "dark" ? "切换到浅色" : "切换到深色"}
          >
            {theme === "dark" ? "☀" : "☾"}
          </button>
          <button className="primary" onClick={pickFolder} disabled={busy}>
            {busy ? "读取中…" : folder ? "换个文件夹" : "选择文件夹"}
          </button>
          <label className="search">
            <span aria-hidden>⌕</span>
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") rememberQuery(query);
              }}
              onBlur={() => rememberQuery(query)}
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
          {folder ? (
            <button
              className={`refresh${pinned.includes(folder) ? " is-on" : ""}`}
              onClick={() => toggleFolderPin(folder)}
              title={pinned.includes(folder) ? "取消收藏这个目录" : "收藏这个目录，下次排在前面"}
            >
              {pinned.includes(folder) ? "★ 已收藏" : "☆ 收藏"}
            </button>
          ) : null}
          {entries.length > 0 ? (
            <button
              className={`refresh${overviewOpen ? " is-on" : ""}`}
              onClick={() => setOverviewOpen(!overviewOpen)}
              title="看看这个文件夹的构成"
            >
              概览
            </button>
          ) : null}
          {duplicateGroups.length > 0 ? (
            <button className="refresh dupe-open" onClick={() => setDupesOpen(true)} title="按文件名和大小找出疑似重复的文档">
              疑似重复 {duplicateGroups.length} 组
            </button>
          ) : null}
        </span>
      </div>

      {overviewOpen && entries.length > 0 ? (
        <div className="overview-bar" aria-label="文件夹概览">
          <div className="overview-block">
            <span className="overview-label">类型</span>
            <div className="overview-kinds">
              {overview.kinds.map(([ext, item]) => (
                <span key={ext} className="overview-kind">
                  {ext}
                  <em>{item.count}</em>
                </span>
              ))}
            </div>
          </div>
          <div className="overview-block">
            <span className="overview-label">最大</span>
            <span className="overview-text">
              {overview.heaviest.map((item) => `${item.name} ${sizeText(item.size)}`).join(" · ") || "—"}
            </span>
          </div>
          <div className="overview-block">
            <span className="overview-label">最近更新</span>
            <span className="overview-text">
              {overview.newest ? `${overview.newest.name} · ${dateText(overview.newest.modified)}` : "—"}
            </span>
          </div>
          <div className="overview-actions">
            <span className="overview-total">共 {sizeText(overview.bytes)}</span>
            <button className="refresh" onClick={copyOverview} title="把这段概览复制成纯文本">复制概览</button>
            <button className="refresh" onClick={() => setOverviewOpen(false)}>收起</button>
          </div>
        </div>
      ) : null}

      {query.trim() === "" && queryHistory.length > 0 ? (
        <div className="query-history" aria-label="最近搜索">
          <span>最近搜索</span>
          {queryHistory.map((item) => (
            <button
              key={item}
              className="query-chip"
              onClick={() => {
                setQuery(item);
                searchRef.current?.focus();
              }}
              title={`搜索「${item}」`}
            >
              {item}
            </button>
          ))}
          <button className="query-clear" onClick={clearQueryHistory} title="清空最近搜索">
            清空
          </button>
        </div>
      ) : null}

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
                {item.key === "all"
                  ? entries.length
                  : item.key === "pin"
                    ? entries.filter((entry) => pins.has(entry.path)).length
                    : entries.filter((entry) => kindOf(entry.ext) === item.key).length}
              </span>
            </button>
          ))}
        </div>
        <div className="toolbar-right">
          <button className="sort" onClick={() => exportList()} title="把当前列表导出为 Markdown 台账">
            导出台账
          </button>
          <button className="sort" onClick={() => void exportSheet()} title="把当前列表导出为 .xlsx，带筛选与列宽">
            导出表格
          </button>
          <button className="sort" onClick={() => setSortDesc((desc) => !desc)} title="切换升序 / 降序">
            {sortLabel}
          </button>
        </div>
      </div>

      {chosen.size > 1 ? (
        <div className="batch-bar">
          <span className="batch-count">已选 {chosen.size} 份</span>
          {batchOpen ? (
            <input
              className="batch-input"
              autoFocus
              value={batchTag}
              placeholder="标签名，回车应用到所选"
              onChange={(event) => setBatchTag(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                if (!batchTag.trim()) return;
                for (const path of chosen) addTag(path, batchTag);
                say(`已给 ${chosen.size} 份文档打上「${batchTag.trim()}」`);
                setBatchTag("");
                setBatchOpen(false);
              }}
            />
          ) : (
            <button className="ghost small" onClick={() => setBatchOpen(true)}>
              批量打标签
            </button>
          )}
          <button
            className="ghost small"
            onClick={() => void copyText(Array.from(chosen).join("\r\n"), `${chosen.size} 条路径`)}
          >
            复制路径
          </button>
          <button
            className="ghost small"
            onClick={() => {
              setChosen(new Set());
              setBatchOpen(false);
              setBatchTag("");
            }}
          >
            清除选择
          </button>
          <span className="batch-hint">Ctrl 点选 · Shift 连选</span>
        </div>
      ) : null}

      <main className="body">
        {tree.length > 0 || allTags.length > 0 ? (
          <nav className="tree" aria-label="目录树">
            <div className="tree-head">目录</div>
            <button className={`tree-row${dirFilter ? "" : " active"}`} onClick={() => pickDir("")}>
              <span className="tree-name">全部文档</span>
              <span className="tree-count">{entries.length}</span>
            </button>
            {tree.map(([dir, count]) => {
              const depth = dir.split(" / ").length;
              return (
                <button
                  key={dir}
                  className={`tree-row${dirFilter === dir ? " active" : ""}`}
                  style={{ paddingLeft: 10 + (depth - 1) * 14 }}
                  onClick={() => pickDir(dir)}
                  title={dir}
                >
                  <span className="tree-name">{dir.split(" / ").slice(-1)[0]}</span>
                  <span className="tree-count">{count}</span>
                </button>
              );
            })}
            {hits.length > 0 ? (
              <div className="hits">
                <div className="tree-head">
                  正文命中 {hits.length}
                  <button
                    className="hit-copy"
                    title="把全部命中路径、行号与片段复制到剪贴板"
                    onClick={() =>
                      void copyText(
                        hits.map((hit) => `${hit.path} · 第 ${hit.line} 行\n${hit.text}`).join("\n\n"),
                        "命中清单",
                      )
                    }
                  >
                    复制清单
                  </button>
                </div>
                {hits.map((hit) => (
                  <button
                    key={`${hit.path}-${hit.line}`}
                    className="hit-row"
                    onClick={() => {
                      const entry = entries.find((item) => item.path === hit.path);
                      if (entry) void selectEntry(entry);
                    }}
                    title={`${hit.path} · 第 ${hit.line} 行`}
                  >
                    <span className="hit-name">{hit.path.split(/[\\/]/).pop()}</span>
                    <span className="hit-line">第 {hit.line} 行</span>
                    <span className="hit-text">{hit.text}</span>
                  </button>
                ))}
              </div>
            ) : null}
            {allTags.length > 0 ? (
              <div className="hits tags-block">
                <div className="tree-head">标签 · {allTags.length}</div>
                <div className="tag-cloud">
                  {allTags.map(([name, count]) => (
                    <button
                      key={name}
                      className={`tag-chip${tagFilter === name ? " on" : ""}`}
                      onClick={() => setTagFilter(tagFilter === name ? "" : name)}
                      title={tagFilter === name ? "取消按这个标签筛选" : `只看带「${name}」的文档`}
                    >
                      {name}
                      <span>{count}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </nav>
        ) : null}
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
                        {orderedRecent.map((item) => {
                          const pinnedHere = pinned.includes(item);
                          return (
                            <span key={item} className={`recent-slot${pinnedHere ? " pinned" : ""}`}>
                              <button className="recent-item" onClick={() => scanFolder(item)} title={item}>
                                {item.split(/[\\/]/).filter(Boolean).pop() ?? item}
                              </button>
                              <button
                                className={`recent-pin${pinnedHere ? " on" : ""}`}
                                onClick={() => toggleFolderPin(item)}
                                title={pinnedHere ? "取消收藏这个目录" : "收藏这个目录，下次排在前面"}
                                aria-label={pinnedHere ? "取消收藏目录" : "收藏目录"}
                              >
                                {pinnedHere ? "★" : "☆"}
                              </button>
                            </span>
                          );
                        })}
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
            ) : (
              filtered.map((item) => (
                <button
                  key={item.path}
                  className={`row${item.path === activePath ? " active" : ""}${chosen.size > 1 && chosen.has(item.path) ? " chosen" : ""}`}
                  onClick={(event) => {
                    if (event.shiftKey && activePath) {
                      const from = filtered.findIndex((row) => row.path === activePath);
                      const to = filtered.findIndex((row) => row.path === item.path);
                      if (from !== -1 && to !== -1) {
                        const [a, b] = from <= to ? [from, to] : [to, from];
                        setChosen(new Set(filtered.slice(a, b + 1).map((row) => row.path)));
                        void selectEntry(item);
                        return;
                      }
                    }
                    if (event.ctrlKey || event.metaKey) {
                      setChosen((previous) => {
                        const next = new Set(previous);
                        if (next.has(item.path)) next.delete(item.path);
                        else next.add(item.path);
                        return next;
                      });
                      void selectEntry(item);
                      return;
                    }
                    setChosen(new Set([item.path]));
                    void selectEntry(item);
                  }}
                  onDoubleClick={openActive}
                  title={item.path}
                >
                  <span className="row-name">
                    <span className={`ext ${EXT_TONE[item.ext] ?? "other"}`}>{item.ext || "?"}</span>
                    <span className="name-text">{item.name}</span>
                    {pins.has(item.path) ? (
                      <span className="pin-mark" title="已收藏">
                        ★
                      </span>
                    ) : null}
                    {(tags[item.path] ?? []).slice(0, 2).map((name) => (
                      <span key={name} className="row-tag">
                        {name}
                      </span>
                    ))}
                    {relDir(item.path) ? (
                      <span className="row-dir" title={relDir(item.path)}>
                        {relDir(item.path)}
                      </span>
                    ) : null}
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
                  {active.ext.toUpperCase()} · {sizeText(active.size)}
                  {kindOf(active.ext) === "image" || active.chars === 0 ? "" : ` · ${active.chars.toLocaleString()} 字`}
                </div>
                <div className="preview-actions">
                  {active.ext === "md" ? (
                    <span className="seg" role="tablist" aria-label="预览方式">
                      <button
                        className={mdMode === "doc" ? "on" : ""}
                        onClick={() => setMdMode("doc")}
                        role="tab"
                        aria-selected={mdMode === "doc"}
                      >
                        排版
                      </button>
                      <button
                        className={mdMode === "raw" ? "on" : ""}
                        onClick={() => setMdMode("raw")}
                        role="tab"
                        aria-selected={mdMode === "raw"}
                      >
                        原文
                      </button>
                    </span>
                  ) : null}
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
                  <button className="ghost small pin-btn" onClick={() => togglePin(active.path)} title="收藏后在「收藏」里单独查看">
                    {pins.has(active.path) ? "★" : "☆"}
                  </button>
                  <button className="ghost small" onClick={() => copyText(active.path, "路径")} title="复制完整路径">
                    复制路径
                  </button>
                  {preview ? (
                    <button className="ghost small" onClick={() => copyText(preview, "正文")} title="复制抽取出来的文字层">
                      复制正文
                    </button>
                  ) : null}
                  <button
                    className="primary small"
                    onClick={() => {
                      if (preferredApp) void launchWith(preferredApp);
                      else setPicker(true);
                    }}
                    title={preferredApp ? `用 ${preferredApp.name} 打开（可换）` : "从已识别的软件里选一个打开"}
                  >
                    {preferredApp ? `用 ${preferredApp.name} 打开` : "选择打开方式"}
                  </button>
                  <button className="ghost small" onClick={() => setPicker(true)} title="换一个软件打开">
                    换
                  </button>
                  <button className="ghost small" onClick={revealActive} title="在文件夹中显示">
                    显示位置
                  </button>
                </div>
                <div className="active-tags">
                  {(tags[active.path] ?? []).map((name) => (
                    <button key={name} className="tag-chip on" onClick={() => dropTag(active.path, name)} title="点一下去掉这个标签">
                      {name} ×
                    </button>
                  ))}
                  <input
                    className="tag-input"
                    value={tagInput}
                    placeholder="加标签，回车确认"
                    onChange={(event) => setTagInput(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      addTag(active.path, tagInput);
                      setTagInput("");
                    }}
                  />
                </div>
              </header>
              {active.ext && kindOf(active.ext) === "image" ? (
                <div className="preview-image">
                  <img src={convertFileSrc(active.path)} alt={active.name} />
                  <span className="image-cap">图片预览 · {active.ext.toUpperCase()} · {sizeText(active.size)}</span>
                </div>
              ) : active.ext === "md" && mdMode === "doc" ? (
                <div className="preview-doc" dangerouslySetInnerHTML={{ __html: mdHtml }} />
              ) : (
                <div className="preview-text">{highlight(preview, query)}</div>
              )}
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
      {showApps ? (
        <div className="sheet-veil" onClick={() => setShowApps(false)}>
          <div className="sheet" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-head">
              <strong>已识别的软件</strong>
              <button className="ghost small" onClick={() => setShowApps(false)}>
                关闭
              </button>
            </div>
            <p className="sheet-sub">
              Fangwork 下 {apps.length} 个软件已接进来。
              {active ? `当前选中「${active.name}」，支持它的软件会把这份文档一起送过去。` : "点一行直接启动。"}
            </p>
            <div className="sheet-list">
              {apps.map((item) => {
                const carries = Boolean(active && item.exts.includes(active.ext));
                return (
                  <button
                    key={item.id}
                    className={carries ? "sheet-item carries" : "sheet-item"}
                    onClick={() => {
                      if (carries && active) {
                        invoke("open_with", { exe: item.exe, path: active.path })
                          .then(() => say(`已用 ${item.name} 打开`))
                          .catch((error) => say(`打开失败：${String(error)}`));
                        return;
                      }
                      invoke("launch_app", { exe: item.exe })
                        .then(() => say(`已启动 ${item.name}`))
                        .catch((error) => say(`启动失败：${String(error)}`));
                    }}
                    title={carries && active ? `${item.name} 打开 ${active.name}` : item.exe}
                  >
                    <span className="sheet-name">
                      {item.name}
                      {carries ? <em className="carry-tag">带上当前文档</em> : null}
                    </span>
                    <span className="sheet-ext">{item.exts.length > 0 ? item.exts.join(" · ") : "通用"}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}
      {dupesOpen ? (
        <div className="sheet-veil" onClick={() => setDupesOpen(false)}>
          <div className="sheet dupe-sheet" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-head">
              <strong>疑似重复 {duplicateGroups.length} 组</strong>
              <button className="ghost small" onClick={() => setDupesOpen(false)}>
                关闭
              </button>
            </div>
            <p className="sheet-sub">
              按「文件名 + 大小」归组，不会删除或移动任何文件；点一份直接跳到预览，自己确认后再处理。
            </p>
            <div className="sheet-list">
              {duplicateGroups.map((group) => (
                <div className="dupe-group" key={`${group[0].name}-${group[0].size}`}>
                  <div className="dupe-head">
                    <span className="dupe-name">{group[0].name}</span>
                    <span className="dupe-meta">{sizeText(group[0].size)} · {group.length} 份</span>
                  </div>
                  {group.map((entry) => (
                    <button
                      className="sheet-item dupe-row"
                      key={entry.path}
                      onClick={() => {
                        void selectEntry(entry);
                        setDupesOpen(false);
                      }}
                      title={entry.path}
                    >
                      <span className="dupe-path">{folder ? entry.path.slice(folder.length + 1) : entry.path}</span>
                      <span className="sheet-ext">{new Date(entry.modified * 1000).toLocaleDateString("zh-CN")}</span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : null}
      {picker && active ? (
        <div className="sheet-veil" onClick={() => setPicker(false)}>
          <div className="sheet" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-head">
              <strong>用哪个软件打开</strong>
              <button className="ghost small" onClick={() => setPicker(false)}>
                关闭
              </button>
            </div>
            <p className="sheet-sub">
              {active.name} · 已识别 Fangwork 下 {apps.length} 个软件，选完会记住这个扩展名的选择。
            </p>
            <div className="sheet-list">
              {recommendedApps.length > 0 ? (
                <div className="sheet-group">
                  <span className="sheet-label">推荐</span>
                  {recommendedApps.map((item) => (
                    <button key={item.id} className="sheet-item" onClick={() => void launchWith(item)} title={item.exe}>
                      <span className="sheet-name">{item.name}</span>
                      <span className="sheet-ext">{item.exts.join(" · ")}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {otherApps.length > 0 ? (
                <div className="sheet-group">
                  <span className="sheet-label">{recommendedApps.length > 0 ? "其他已识别软件" : "已识别软件"}</span>
                  {otherApps.map((item) => (
                    <button key={item.id} className="sheet-item" onClick={() => void launchWith(item)} title={item.exe}>
                      <span className="sheet-name">{item.name}</span>
                      <span className="sheet-ext">{item.exts.length > 0 ? item.exts.join(" · ") : "通用"}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
      {dropping ? (
        <div className="drop-veil">
          <div className="drop-box">松手收录这个文件夹</div>
        </div>
      ) : null}
    </div>
  );
}



