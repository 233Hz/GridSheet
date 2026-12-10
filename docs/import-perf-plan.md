# 导入性能后续计划（P1 / P2）

本文档记录 Web 端 xlsx 导入性能优化的进度、剩余工作、验收指标和测量方法。
P0 与 P1（列式传输、两段式导入、进度与取消）已完成；P1-4 与 P2 仍为可选项。

## 1. 现状与目标

用户反馈：导入较大的 Excel 文件「特别慢，而且卡」。

拆开看是两件事：

- **慢**：解析在 Web Worker 里做，界面不冻结，但要等很久才出现导入对话框。
- **卡**：主线程上的 JSON.parse、工作簿重建、自动存档、公式同步，都会产生 100–600ms 的停顿。

P0 后的实测（10 万行 × 6 列 = 60 万单元格，3.8 MB xlsx，Windows + headless Chromium）：

| 阶段 | P0 前 | P0 后 |
| --- | --- | --- |
| 选文件 → 导入对话框 | 6.26 s | 4.94 s |
| Worker `parseXlsx` 合计 | 5.29 s | 3.97 s |
| ├ SheetJS `XLSX.read` | 2.28 s | 2.28 s（未动） |
| ├ `readXlsxExtras` 样式扫描 | 1.75 s | 0.86 s |
| └ 逐格组装 | 1.26 s | ≈ 0.78 s |
| Worker 序列化 + `JSON.stringify` | 0.22 s（13.5 MB 字符串） | 0.22 s（未动） |
| 确认导入的最长主线程块 | 585 ms | 451–555 ms |
| 导入后自动存档长任务 | 236 + 353 ms | 75 + 50 ms |
| 编辑一格后的自动存档 | 255 + 351 ms | 78 ms |
| 2 万条公式文件：确认导入 | 同步冻结 0.5–1 s | 152 ms，最长 93 ms，后台计算无 >50 ms 长任务 |

剩余目标（P1 完成后）：

- 60 万单元格端到端（选文件 → 可编辑）**≤ 3 s**；
- 确认导入阶段 **最长长任务 < 150 ms**；
- 多工作表大文件，只解析用户勾选的表。

## 2. P0 已完成内容（本次提交）

- `src/io/xlsxStyles.ts`：样式扫描重写
  - `unzipSync` 带 `filter`，只解压 styles / workbook / rels / worksheets；
  - 单遍索引扫描，不再每格 `new RegExp`、不再 `matchAll` 建 50 万条对象；
  - 输出「地址 → 调色板下标」+ 共享调色板；
  - 列宽 / 行高 / 隐藏行并入同一次扫描（不再依赖 SheetJS 的 `!cols` / `!rows`）。
- `src/io/xlsx.ts`：
  - `for...in` 遍历、`parseA1Ref` 一次解析地址（删掉 `decode_cell` 二次解析）；
  - 样式按调色板下标批量 intern；
  - 关闭 `cellNF`（保留 `cellStyles`：SheetJS 只有在打开它时才保留「只有公式、没有缓存值」的单元格）；
  - 公式单元格保留文件里的缓存值 `v`。
- `src/core/serialize.ts` + `src/persistence/autosave.ts` + `src/core/schedule.ts`：
  - `encodeWorkbookAsync`：分块构建 cells、分块 stringify、流式 gzip，块间用 MessageChannel 让出主线程；
  - 存档并发保护；大文档首次自动存档延后到 4 s。
- `src/core/formula.ts` + `src/core/model.ts` + `src/store/editorStore.ts`：
  - `syncSheetChunked`：按约 6000 格的区块写入并即时重算，最大块约 60 ms；
  - 大工作簿导入 / 追加后改为后台分块同步；公式格先显示缓存值；
  - 文档一改动即中止后台同步，由编辑路径的 `ensureAllSynced` 兜底。
- 测试：新增缓存值占位、分块同步、分块编码一致性用例，共 76 个测试（P1 后为 79 个）。

## 3. P1：消除主线程重建与传输开销

### P1 实施结果（已完成）

- **P1-1 列式传输**：Worker 不再 `JSON.stringify` 整个工作簿，改为每个工作表一组
  `Int32Array` / `Uint8Array` / `Float64Array` + 字符串 / 公式表；
  `postMessage` 时转移底层 `ArrayBuffer`（零拷贝），主线程 `workbookFromColumnarAsync`
  按 2 万格分帧写入 `Map`。新增 `src/io/xlsxColumnar.ts` 与往返 / 分帧重建用例。
- **P1-2 两段式导入**：新增 `src/io/xlsxZip.ts`，只解压 workbook / rels 并流式读取每张表
  `<dimension>` 开头；确认后把选中表重新打包成最小 xlsx 交给 SheetJS，未勾选表不再解压。
  追加工作表复用同一会话协议。
- **P1-3 进度与取消**：Worker 解析时按 ≤100ms 节奏回传进度，加载遮罩显示表名、百分比和
  「取消」按钮；取消会 `terminate()` Worker 并中止主线程分帧重建。180 s 超时保留。
- **实测（10 万行 × 6 列，3.8 MB，Windows + headless Edge）**：
  - 选文件 → 对话框：**≈ 0.21 s**（目标 ≤0.5 s）
  - 确认导入 → 可编辑：**≈ 3.3–3.7 s**（P1-1 目标 ≤4.2 s）
  - 确认阶段最长长任务：**≈ 60–90 ms**（目标 <150 ms）
  - 多表文件只勾选部分工作表时，第二段只解压并解析选中的表
- **下一步**：若要继续逼近整体 ≤3 s，需要削减 SheetJS 的 1.5–2 s 解析成本（P2 WASM
  或自研解析器）；P1-4 存档增量序列化仍是可选项。

### 超大公式表补充优化（已完成）

- 新增 `src/core/formulaRemote.ts` / `src/core/formula.worker.ts`：超过 100 万格或
  5 万条公式的工作簿自动把 HyperFormula 放到 Worker。
- 主线程只维护公式结果缓存；切表、滚动、重绘不等待公式重算。
- 编辑单元格时把增量的 `r/c/content` 发给 Worker，Worker 用 `batch` 重算并回传变化的单元格。
- 计算期间公式格显示 xlsx 缓存值，状态栏显示「公式后台计算中…」；完成后自动刷新。

### P1-1 Worker → 主线程改列式传输（最高优先级）

**问题**：Worker 把整个工作簿序列化成 13.5 MB JSON 字符串（60 万格），主线程 `JSON.parse`（约 145–165 ms）+ `workbookFromDoc` 重建（约 260 ms）构成确认导入阶段 451–555 ms 的单块。

**做法**：
- 新增内部传输格式（不走 `SerializedDoc`）：每个工作表用列式 TypedArray
  - `rows: Int32Array`、`cols: Int32Array`
  - 值：`Float64Array`（数值）+ `stringTable` + `tags: Uint8Array`（数值/字符串/布尔/空）
  - 公式：`formulaIds: Int32Array` + 公式字符串表
  - 样式：`styleIds: Int32Array` + 调色板
- 用 `postMessage({ buffers }, transfer)` 零拷贝传回，主线程直接按索引写 `Map`；
- 重建按 2 万格分帧（复用 `createMainThreadYielder`），期间显示既有 `loading` 进度文案；
- `SerializedDoc`（IndexedDB 存档）保持不变，避免存档格式迁移。

**验收**：
- 确认导入最长长任务 < 150 ms；
- 60 万格端到端 ≤ 4.2 s；
- 峰值内存（`performance.memory.usedJSHeapSize`）比现在低 20% 以上；
- 现有 xlsx 往返测试 + 样式/列宽/冻结断言全绿。

### P1-2 两段式导入：先出对话框，只解析选中的表

**问题**：现在必须等所有工作表解析 + 序列化完成才弹对话框；用户在对话框里取消勾选的表也已经付过解析成本。

**做法**：
- Worker 第一段只解析 `xl/workbook.xml`、`xl/_rels/workbook.xml.rels` 和各表 `<dimension ref>`（几十毫秒），返回表名与规模；
- 用户确认后再把选中的表名发回 Worker，第二段只解析这些表并回传 P1-1 的列式数据；
- 取消 / 关闭对话框时直接 terminate Worker。

**验收**：
- 多工作表文件：弹窗 ≤ 0.5 s；
- 只勾选 1/5 张表时，Worker 解析量约为现在的 1/5；
- 「追加工作表」流程复用同一段协议。

### P1-3 解析进度与取消

- Worker 每处理 N 行（或每 100 ms）`postMessage({ progress })`；
- `loading` 遮罩显示百分比与当前表名；
- 「取消」按钮 terminate Worker，恢复原文档状态；
- 兜底：现有 180 s 超时保留。

**验收**：进度更新间隔 ≤ 200 ms；取消后 100 ms 内 Worker 终止，界面无残留 loading。

### P1-4 自动存档进一步优化（可选）

- 目前仍是「整本工作簿」序列化，只是分块；60 万格约 39 次 stringify + 一次 gzip。
- 可选方案：只序列化「脏工作表」，或把列式编码结果直接作为存档格式（需要存档版本号 + 迁移）。
- 验收：编辑一格后的存档总 CPU 时间下降 50%，最大长任务保持 < 100 ms。

## 4. P2：WASM（calamine）方案

结论（详见上一轮评估）：**方向可行，但必须自研薄绑定，且排在 P1 之后。**

- 现成 npm 包不能用：`calamine@0.1.0` 只有值（无公式/样式/合并），`@krllc/calamine-wasm` 明确不暴露样式、公式、合并。
- 上游 calamine 0.38+ 已有 `worksheet_style()` 与 `next_cell_with_style_id()`，0.39+ 补齐共享 / 数组公式，但**列宽 / 行高 / 隐藏行 / 冻结窗格仍未暴露**（issue #417 仍 open），需要额外扫描或自研 Rust 解析。
- 预期收益：Worker 解析 3.97 s → 0.8–1.5 s（SheetJS 2.28 s + 样式扫描 0.86 s + 逐格 0.78 s 基本都能省掉）。
- 预期成本：Rust + wasm-bindgen 绑定 1–2 周、语料回归 1 周、Vite / CI（rustup + wasm-pack + binaryen）2–3 天；wasm 包体约 370–550 KB gz。

**PoC 验收门槛（四项必须同时满足）**：
1. 60 万格样本 Worker 内解析 ≤ 1.5 s；
2. 样式输出与现有 `readXlsxExtras` 逐格对齐，`src/io/xlsx.test.ts` 往返全绿；
3. wasm 峰值内存低于当前方案；
4. 包体 ≤ 550 KB gz，dev 与 `build:pages`（base=/GridSheet/）都能在 Worker 中加载。

**落地约束**：
- 只替换 xlsx 值/样式解析，`.xls` 继续走 SheetJS 回退；
- 输出直接是 P1-1 的列式缓冲，避免再引入 JSON；
- 保留 `importEngine = 'js' | 'wasm'` 开关，便于回退与 A/B；
- 若 PoC 任一门槛不达标，放弃 wasm，转为「自研 quick-xml 单遍解析器」的备选（工作量更大，但无字段缺口）。

## 5. 测量方法

### 5.1 端到端（真实 UI）

1. `pnpm dev --port 5180` 启动开发服务器；
2. 用 ego-browser / Playwright 打开页面，先 `page.evaluate` 生成测试文件（项目自己的导出器，保证样式与真实导出一致）：
   ```js
   const { createBenchmarkWorkbook } = await import('/src/core/benchmark.ts')
   const { EditorModel } = await import('/src/core/model.ts')
   const { exportXlsx } = await import('/src/io/xlsx.ts')
   const bytes = exportXlsx(new EditorModel(createBenchmarkWorkbook(100000)))
   // base64 回传给 Node 写成临时 xlsx（3.8 MB）
   ```
3. 注入长任务观察器，再 `setInputFiles` 走真实导入：
   ```js
   new PerformanceObserver((list) => {
     for (const e of list.getEntries()) window.__lt.push(Math.round(e.duration))
   }).observe({ entryTypes: ['longtask'] })
   ```
4. 记录：弹窗耗时、确认导入最长长任务、自动存档长任务、编辑一格后的长任务；
5. 结束前 `indexedDB.deleteDatabase('keyval-store')` 清理测试存档。

### 5.2 分阶段（dev server 内的模块导入）

在页面里直接 `import('/src/io/xlsx.ts')` 等模块，分别计时 `XLSX.read`、`readXlsxExtras`、`parseXlsx`、`serializeWorkbook + JSON.stringify`、`JSON.parse`、`workbookFromDoc`、`encodeWorkbookAsync`、`syncAllFormulasAsync`。
注意：单次 `page.evaluate` 有 15 s 安全上限，大样本要拆成多次调用。

## 6. 风险与回退

- **存档兼容**：P1-1 不改变 `SerializedDoc`，P1-4 若改存档格式必须升版本并提供旧档读取。
- **公式后台计算**：中止条件依赖 `docSeq`；新增异步路径时要确保沿用同一校验，否则会写入过期数据。
- **样式保真**：`readXlsxExtras` 的扫描依赖双引号属性；遇到非常规生成器时走「整包解压」回退，改动时保留该回退。
- **`.xls`**：任何 wasm / 自研解析都必须保留 SheetJS 回退分支。
- **CI**：wasm 构建会显著拉长流水线，需缓存 Rust / wasm-pack 产物；当前 Pages 部署流程不变。
