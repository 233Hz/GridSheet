# GridSheet · 格子

一个**纯前端、无需后端**的高性能 Excel 类表格编辑器。Canvas 自绘网格 + HyperFormula 公式引擎 + 自研 xlsx 样式读写，所有数据只留在浏览器里。

**在线演示：<https://233hz.github.io/GridSheet/>**（GitHub Pages，推送 `main` 自动部署）

```bash
git clone https://github.com/233Hz/GridSheet.git
cd GridSheet
pnpm install
pnpm dev
```

![浅色主题](docs/screenshot-light.png)

## 特性

- **高性能网格**：Canvas 2D 虚拟滚动，只绘制视口内单元格；20 万行 × 6 列（120 万单元格）实测稳定 60fps
- **公式引擎**：接入 HyperFormula，支持 400+ 函数、跨表引用、依赖图增量重算、循环引用 / 错误值提示；输入公式时提供函数名补全、中文说明与用法示例，并可用鼠标点选 / 拖选单元格插入引用
- **完整编辑体验**：双击 / F2 / 直接输入编辑、公式栏、名称框跳转、编辑公式时高亮引用区域、Alt+Enter 换行、自动换行、合并单元格
- **格式系统**：字体、字号、加粗 / 斜体 / 下划线 / 删除线、Excel 风格预设调色板（文字色 / 填充色）、边框、水平 / 垂直对齐、数字格式（数值 / 货币 / 百分比 / 日期 / 时间 / 科学计数 / 文本）、格式刷（支持拖选批量应用）
- **表格操作**：撤销 / 重做、复制 / 剪切 / 粘贴（与 Excel / Google Sheets 互通）、删除内容、清除格式、插入 / 删除行列、整行 / 整列拖选、排序（按内容范围裁剪，整列数据 ≤ 10 万行即可排序）、查找替换（仅在当前工作表查找、查找全部结果列表、以背景色标注全部匹配、逐个跳转；大表查找分片执行，输入不卡顿）
- **筛选**：Excel 风格自动筛选，表头漏斗按钮、值搜索与多选、按显示值隐藏行，过滤后仍保持 60fps
- **区域对比**：按住 Ctrl 拖选两块相同大小的区域，或在区域 A 选好后切换工作表框选区域 B，即可跨表逐单元格对比数据；深色边框标出差异并列出明细
- **关联字段**：框选两列的关联字段，Alt+点击字段即可跳到对应数据，Alt+← 返回上一跳；重复键会一次选中所有匹配行
- **智能填充**：拖拽填充柄识别数字等差、日期序列、`Item 1` 文本编号，自动平移公式相对引用
- **视图能力**：冻结行列、拖拽调整行高列宽、双击自动列宽、缩放 50%–200%（保持左上角内容位置）、滚动条长度随已用内容自适应、深浅主题
- **多工作表**：新增 / 删除 / 重命名 / 拖拽排序 / 颜色标记
- **文件互通**：xlsx 导入导出（值、公式、合并、列宽行高、冻结、数字格式与常用样式，导入时可勾选一个或多个工作表）、CSV 导入导出；导入支持替换或追加，CSV 可一次选择多个文件并合并为多个工作表
- **本地自动保存**：编辑防抖写入 IndexedDB，gzip 压缩，刷新不丢数据
- **压测模式**：一键生成 20 万行测试数据（不参与自动保存）

![深色主题](docs/screenshot-dark.png)

公式函数提示：

![公式函数提示](docs/screenshot-formula.png)

筛选与区域对比：

![筛选](docs/screenshot-filter.png)

![区域对比](docs/screenshot-compare.png)

关联字段：

![关联字段](docs/screenshot-link.png)

## 快速开始

要求 Node.js 20+、pnpm 10+。

```bash
pnpm install
pnpm dev        # 开发服务器，默认 http://localhost:5173
pnpm build      # 类型检查 + 生产构建
pnpm preview    # 预览构建产物
pnpm test       # 运行单元测试（Vitest）
pnpm build:pages # 构建 GitHub Pages 版本（base = /GridSheet/）
```

### GitHub Pages 部署

页面地址：<https://233hz.github.io/GridSheet/>

`.github/workflows/deploy.yml` 会在每次推送到 `main` 时自动执行：安装依赖 → 单元测试 → Pages 构建 → 上传并部署。也可以在 GitHub 仓库的 Actions 页面手动触发 `workflow_dispatch`。

如果 fork 后部署到自己的仓库，需要：
1. 修改 `vite.config.ts` 中 `mode === 'pages'` 时的 base 为自己的仓库名。
2. 在仓库 **Settings → Pages → Build and deployment → Source** 选择 **GitHub Actions**。

首次打开会载入一份带公式、格式、冻结窗格的示例工作簿。也可以从「文件」菜单新建空白工作簿、导入 xlsx / CSV，或生成压测数据。

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 移动活动单元格 | 方向键 / Tab / Enter |
| 扩展选区 | Shift + 方向键 / Shift + 点击 |
| 跳转到数据边缘 | Ctrl + 方向键 |
| 跳到 A1 / 数据末尾 | Ctrl + Home / Ctrl + End |
| 翻页 | PageUp / PageDown |
| 选中整行 / 整列 | Shift + Space / Ctrl + Space |
| 全选 | Ctrl + A |
| 编辑当前单元格 | F2 / 双击 / 直接输入 |
| 确认 / 取消编辑 | Enter / Esc（Alt+Enter 换行） |
| 清除内容 | Delete / Backspace |
| 复制 / 剪切 / 粘贴 | Ctrl + C / X / V |
| 撤销 / 重做 | Ctrl + Z / Ctrl + Y（或 Ctrl + Shift + Z） |
| 加粗 / 斜体 / 下划线 | Ctrl + B / I / U |
| 向下 / 向右填充 | Ctrl + D / Ctrl + R |
| 查找替换 | Ctrl + F |
| 公式函数建议 | 输入 = 与函数前缀；↑↓ 选择，Enter / Tab 插入，Esc 关闭 |
| 跳转到关联数据 | Alt + 点击关联字段 |
| 返回上一跳 | Alt + ← |
| 保存到本地 | Ctrl + S |
| 放大 / 缩小 / 恢复 | Ctrl + = / Ctrl + - / Ctrl + 0 |

鼠标：

- 拖拽列头 / 行头可连续选中整列 / 整行；拖拽列头 / 行头边界调整尺寸，双击边界自动适配
- 拖拽选区右下角填充柄自动填充
- 开启筛选后，点击表头右侧漏斗按钮设置筛选条件
- 区域对比：先框选一块区域，按住 **Ctrl** 再拖选另一块相同大小的区域，然后点击工具栏「区域对比」
- 右键打开上下文菜单
- 编辑公式时，直接点击或拖选单元格会插入单元格 / 区域引用（如 `=SUM(A1:B3)`），不会结束编辑

## 数据筛选与区域对比

- 筛选作用于当前选中区域；若只选中一个单元格，则自动作用于当前工作表的有内容区域（自动跳过合并标题行）
- 隐藏行不会删除数据，取消筛选即可恢复；筛选状态为会话级，不写入自动保存存档
- 区域对比比较的是计算后的数据（公式结果参与比较），差异单元格会在两块区域中同时用深色边框标出
- 筛选后的隐藏行仍会参与复制 / 粘贴与选区统计，这一点与 Excel 的行为略有差异

## 关联字段

- **建立关联**：框选一列作为源字段 → 工具栏「关联 → 用当前选区设置关联」→ 切换到目标工作表并框选一列 → 点击底部「建立关联」
- **跳转**：按住 **Alt** 点击关联字段中的单元格，跳到另一张表的对应数据；目标表中的字段同样可以反向跳回
- **返回**：Alt + ← 回到跳转前的位置，最多保留 50 次跳转历史
- **匹配规则**：按单元格显示值匹配，忽略首尾空格、区分大小写；空值不参与关联
- **重复键**：跳到第一条匹配，并同时选中目标表中的全部匹配单元格（底部会提示匹配数量）
- 关联列会在列头显示链环图标；按住 **Alt** 时，鼠标所在的关联单元格会轻微置灰，提示可以点击；工具栏「关联」菜单可查看和删除已有关联
- 关联关系保存在本地自动存档中，**不会写入 xlsx / CSV 导出**；删除工作表会自动清理相关关联，替换工作簿会丢弃全部关联，追加工作表不影响已有关系
- 当前仅支持单列字段，不支持复合键；关联的建立与删除不参与撤销 / 重做
- 插入 / 删除行列或排序后，关联字段记录的行范围不会自动跟随（与公式引用限制一致）；选区之后新增的行也不会自动纳入关联
- 若目标行被筛选隐藏，跳转仍会定位到该行，取消筛选后即可看到

## 性能实测

在 Windows + Edge（headless）环境下的实测数据：

| 指标 | 结果 |
| --- | --- |
| 压测数据规模 | 200,000 行 × 6 列 = 1,200,006 个单元格 |
| 数据生成耗时 | ≈ 0.5–0.6 s |
| 本地存档打开（120 万单元格） | ≈ 1.3 s |
| 自动保存主线程占用 | ≈ 0.4 s（gzip 压缩在后台线程完成） |
| 连续滚动帧率 | 60 fps（1.54 s 内 92 帧） |
| 筛选 17 万 / 20 万行后滚动 | 60 fps（1.57 s 内 92 帧） |
| 筛选应用耗时 | ≈ 0.66 s（20 万行） |
| 20 万行查找 | 输入响应 < 1 ms；匹配结果约 0.9 s 内在后台完成 |
| 单帧绘制单元格 | ≈ 325 个（按视口裁剪） |
| 生产包体积 | 首屏 JS ≈ 1.21 MB（gzip ≈ 307 KB），xlsx 解析 Worker ≈ 359 KB（按需加载，另含 351 KB 主线程回退模块），CSS ≈ 27.6 KB（gzip ≈ 5.2 KB） |
| 单元测试 | 71 个全部通过 |

![压测](docs/screenshot-benchmark.png)

## 设计说明

```
src/
├─ core/                 纯数据层（无 DOM，可单测）
│  ├─ types.ts           Cell / Range / 地址换算
│  ├─ axis.ts            行高列宽：稀疏覆盖 + 二分查找
│  ├─ sheet.ts           稀疏单元格 Map<row*16384+col, Cell>、合并区、结构操作
│  ├─ workbook.ts        多工作表与样式注册表
│  ├─ model.ts           编辑核心：写入、格式、结构操作、排序、撤销命令
│  ├─ formula.ts         HyperFormula 适配与懒同步
│  ├─ fill.ts            填充序列识别、公式相对引用平移
│  ├─ references.ts      公式引用区域解析（编辑时高亮）
│  ├─ clipboard.ts       TSV / HTML 序列化与解析
│  ├─ serialize.ts       IndexedDB 存档的 gzip 序列化
│  ├─ format.ts          输入解析（数字 / 日期 / 公式）与显示格式化
│  ├─ sample.ts          示例工作簿
│  └─ benchmark.ts       20 万行压测数据
├─ render/
│  ├─ renderer.ts        Canvas 渲染器：四象限冻结、选区、表头、滚动条
│  └─ theme.ts           从 CSS 变量读取深色 / 浅色配色
├─ interaction/
│  └─ interactions.ts    鼠标 / 键盘 / 剪贴板 / 填充柄 / 列宽拖拽
├─ components/           React 外围 UI（工具栏、公式栏、页签、查找/筛选/对比、调色板、菜单）
├─ io/                   xlsx 写入器 / 样式读取器、CSV 导入导出
├─ persistence/          IndexedDB 自动保存
└─ store/editorStore.ts  Zustand 状态与命令入口
```

### 为什么快

1. **虚拟化**：只遍历视口内的可见行列，工作表有 104 万行也不会创建对应的 DOM / 对象。
2. **稀疏存储**：空单元格不占内存；批量写入走一次变更记录 + 一次公式重算。
3. **Canvas 分层绘制**：网格、内容、选区、表头、滚动条各自裁剪；冻结区拆成四个象限独立裁剪，滚动时直接重绘。
4. **坐标换算无前缀和数组**：`Axis` 用「默认尺寸 + 稀疏覆盖 + 前缀增量 + 二分」计算像素偏移，行/列数量级再大也是 O(log k)。
5. **文本缓存**：文本宽度、换行结果、`Intl.NumberFormat` 结果均缓存，滚动时不重复测量；绘制时直接复用已计算的单元格值，避免重复查询公式引擎。
6. **公式惰性同步**：纯字面值大表不装载进公式引擎；首次出现公式时才同步公式表及其引用的表，避免为无关的大数据表白白装载公式引擎。
7. **自动保存不阻塞输入**：序列化后使用浏览器原生 `CompressionStream` 异步 gzip，并等主线程空闲再写入 IndexedDB。
8. **大表查找分片执行**：逐格扫描按片让出主线程，输入和滚动不卡顿；匹配结果数组不变时复用高亮索引。
9. **xlsx 后台解析**：SheetJS 的大文件解析放到 Web Worker，导入时主线程仍可响应。
10. **零 React 渲染**：滚动、选区、悬停、编辑浮层之外的一切都直接操作 Canvas；工具栏等外围 UI 才使用 React。

## xlsx 兼容性

- 导入：值、公式、合并单元格、列宽、行高、冻结窗格、常用字体 / 填充 / 边框 / 对齐 / 数字格式（SheetJS 负责值，`xlsxStyles.ts` 负责样式；解析在 Web Worker 中完成，不阻塞主线程）；导入对话框可选择「替换当前工作簿」或「追加工作表」，xlsx 支持勾选多张表，CSV 支持一次选择多个文件（每个文件生成一张表）；追加时重名工作表自动加后缀，公式中的表名引用会同步改写（取消全选时无法导入；引用未导入工作表的跨表公式会显示错误值）
- 导出：自研 OOXML 写入器（`fflate` 打包），保留公式、缓存值、样式、合并、列宽行高、冻结，并设置 `fullCalcOnLoad` 让 Excel 打开时重算
- 已验证「导出 → 再导入」样式、公式、列宽、冻结均保持

## 已知限制

- 插入 / 删除行列、排序时不会像 Excel 那样自动改写公式中的引用（公式文本随单元格移动，结果会重新计算）
- 跨冻结边界的合并单元格会按象限分段绘制，视觉上可能被冻结线切开
- 未实现图表、图片、批注、条件格式、数据透视表、协同编辑与云端存储
- 外部 xlsx 的样式只保留本编辑器支持的子集（主题色做近似映射，自定义数字格式映射到最接近的预设；纯白填充与纯黑字色按主题默认值处理，避免深色模式下不可读）
- 压测数据为了性能不参与自动保存；导入的超大文件首次输入公式时会有一次整表同步耗时
- 剪贴板仅处理纯文本 / HTML 表格，不处理图片或嵌入对象；复制多选区时只复制主选区
- 筛选状态不持久化；筛选后的隐藏行仍会被复制与统计；区域对比一次只比较两块区域（最近选中的两块）
- 整列排序时自动跳过合并标题 / 表头，但不会像 Excel 那样弹出「扩展选定区域」选项，仅对选中列排序

## 浏览器支持

推荐 Chromium / Edge 最新版。Safari、Firefox 需要支持 `navigator.clipboard` 与 `ClipboardItem` 才能完整使用系统剪贴板；不支持时会退化为应用内剪贴板，编辑与渲染不受影响。

## Rust 桌面客户端

仓库内另有原生 Rust 客户端 `rust-client/`（egui + formualizer + umya-spreadsheet / rust_xlsxwriter），
不依赖 Web 版运行时，可独立构建：

```bash
cd rust-client
cargo run          # 开发运行
cargo test         # 单元测试
cargo clippy -- -D warnings
cargo fmt --check
```

已实现虚拟网格、冻结/合并、公式计算与补全、智能填充、查找替换、筛选菜单、区域对比、
关联字段、完整格式工具栏；xlsx / CSV 多表选择与追加导入、公式表名改写、拖拽导入、
CSV 编码识别、`.gridsheet.gz` 存档迁移与本地自动保存；Windows/Linux Rust CI 已配置。
客户端带独立软件图标、版本资源与 PerMonitorV2 DPI manifest，并提供正式便携 zip
（`rust-client/scripts/build-release.ps1`）。细节与剩余工作见
[`rust-client/README.md`](rust-client/README.md) 与
[`rust-client/TODO.md`](rust-client/TODO.md)。

## 开发与测试

```bash
pnpm test
```

单元测试覆盖：坐标轴换算、输入解析与日期序列、填充序列与公式平移、稀疏表结构操作、合并 / 排序 / 撤销、存档序列化、CSV、xlsx 导出导入回环、按表选择与追加导入、关联字段索引与持久化、公式函数建议。

浏览器冒烟测试（需要本机安装 Edge 或 Chrome）：

```bash
pnpm dev
# 另开终端
node scripts/smoke.mjs
# 或指定浏览器 / 地址
BROWSER_PATH="C:/Program Files/Google/Chrome/Application/chrome.exe" URL=http://localhost:5173 node scripts/smoke.mjs
```

## 依赖与许可

- [HyperFormula](https://hyperformula.handsontable.com/)（GPLv3 / 商业双许可）：本项目使用社区版 `gpl-v3` key，因此整体按 **GPL-3.0-or-later** 发布。若用于闭源商业产品，请购买 HyperFormula 商业授权。
- [SheetJS](https://sheetjs.com/)（Apache-2.0）：仅用于读取 xlsx
- [fflate](https://github.com/101arrowz/fflate)（MIT）：gzip / zip
- React、Zustand、Vite、Vitest、Lucide（MIT）
