# Scrinium

小方工作室 Papyra 套件的第五件：本地文档库。给 Penna / Soroban / Lanterna / Voluma 产出的文件一个能查、能读、能打开的地方。

## 功能（1.6.0）

- 选择一个文件夹，递归收录（最多 4 层、4000 个文件）文档，按修改时间倒序；也可以直接把文件夹拖进窗口。
- 文字层抽取：`.txt/.md/.csv/.log/.json/.xml/.html` 直接读；`.docx` 读 `word/document.xml`；`.xlsx` 读 `xl/sharedStrings.xml`；`.pptx` 读全部 `ppt/slides/*.xml`；`.pdf` 逐页取文字层（最多 40 页）。
- 增量索引缓存：按 `mtime + size` 复用上次抽取结果，落在 `%LOCALAPPDATA%\Scrinium\index-cache.json`，只有变化才重写。
- 目录监听：当前目录有新文件/删除/改名时自动重扫（700ms 防抖），并保留当前选中。
- 类型筛选（全部 / 文档 / 表格 / 演示 / PDF / 图片 / 其他 / 收藏）；名称 / 大小 / 修改时间三列表头可排序，再点切换升降序。
- 全文搜索：查询时打开每份文档抽文字再匹配（260ms 防抖、最多 2000 份）；空格分隔多个关键词按「全部命中」处理，目录名也参与匹配。
- 命中导航：`↑ 4/12 ↓` 逐处跳转并把命中段滚到视野中间，当前命中用深黄描边区分。
- 预览：Markdown 可切「排版 / 原文」；图片直接看图；`/` 聚焦搜索框，`Esc` 清空，`↑↓` 选行，`Enter` 打开。
- 星标收藏（本地保存）、复制路径 / 复制正文、导出 Markdown 台账。
- 记住上次的目录、类型筛选、排序、选中文档与深浅色主题。
- 深色主题（右上角 ☾/☀），跟随系统偏好初始化。
- 应用图标：深墨绿 squircle 底、奶白三抽屉档案柜、铜黄放大镜，`icon.ico` 内嵌 16–256 六档尺寸。
- 套件联动：自动识别 Fangwork 下 13 个软件的 release 产物，按扩展名推荐打开方式并记住选择；`scrinium-open.cmd` 供任何软件把文件推给 Scrinium。
- 自带 MCP（`Scrinium.exe --mcp`）：`scrinium_scan`、`scrinium_search`、`scrinium_read`、`scrinium_apps`，全部只读。

## 边界

- 不复制、不移动、不改名、不改用户文档；没有数据库，索引就是每次扫描的内存结果。
- 只有文字层能抽：Lanterna 自绘 PDF 是矢量路径，抽出来 0 字；扫描件 OCR 还没接。
- 只使用标准后缀，不发明私有格式。

## 开发

```
npm install
npm run tauri dev     # 前端 1426
npm run build         # tsc + vite
npm run tauri build   # NSIS 安装包
```

## MCP 配置示例

```json
{
  "mcpServers": {
    "scrinium": { "command": "C:\\\\Program Files\\\\Scrinium\\\\Scrinium.exe", "args": ["--mcp"] }
  }
}
```

*小方工作室 · Papyra*




