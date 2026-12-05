# Scrinium

小方工作室 Papyra 套件的第五件：本地文档库。给 Penna / Soroban / Lanterna / Voluma 产出的文件一个能查、能读、能打开的地方。

## 功能（0.9.1）

- 选择一个文件夹，递归收录（最多 4 层、4000 个文件）文档，按修改时间倒序；也可以直接把文件夹拖进窗口。
- 文字层抽取：`.txt/.md/.csv/.log/.json/.xml/.html` 直接读；`.docx` 读 `word/document.xml`；`.xlsx` 读 `xl/sharedStrings.xml`；`.pptx` 读全部 `ppt/slides/*.xml`；`.pdf` 逐页取文字层（最多 40 页）。
- 类型筛选（全部 / 文档 / 表格 / 演示 / PDF / 其他）；名称 / 大小 / 修改时间三列表头可点击排序，再点切换升降序，排序键含修改时间、名称、大小、字数。
- 全文搜索：查询时真正打开每份文档抽文字再匹配（260ms 防抖、最多 2000 份）；空格分隔多个关键词按「全部命中」处理，预览里多词同时标黄。
- 命中导航：`↑ 4/12 ↓` 逐处跳转并把命中段滚到视野中间，当前命中用深黄描边区分。
- `/` 聚焦搜索框，`Esc` 清空；`↑↓` 选行，`Enter` 打开。
- 应用图标：深墨绿 squircle 底、奶白三抽屉档案柜、铜黄放大镜，`icon.ico` 内嵌 16–256 六档尺寸。
- 最近 6 个收录目录记在本地，「刷新」重扫当前目录；「导出台账」把结果导出成 Markdown 表格。
- 右侧预览文字层；「用系统程序打开」交给系统默认程序，「在文件夹中显示」定位到资源管理器。
- 自带 MCP（`Scrinium.exe --mcp`）：`scrinium_scan`、`scrinium_search`、`scrinium_read`，全部只读。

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
