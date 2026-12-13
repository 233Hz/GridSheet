# GridSheet Rust 客户端

GridSheet 的原生 Rust 桌面客户端（egui + formualizer + umya-spreadsheet / rust_xlsxwriter）。
现有 Web 版仍在仓库根目录，两者互不影响。

## 运行

需要 Rust 1.95+：

```bash
cd rust-client
cargo run              # 开发运行（debug）
cargo run --release    # 日常使用建议用 release：内存约 115 MB，debug 会高出一倍以上
```

渲染后端使用 OpenGL（eframe/glow）：相比 wgpu/DX12 少一层 GPU 抽象，实测常驻内存
从 313 MB 降到 115 MB。若某些驱动在 OpenGL 下表现异常，可在 `Cargo.toml` 加回
`wgpu` feature，并把 `src/lib.rs` 的 `Renderer::Glow` 改为 `Renderer::Wgpu`。

首次启动会载入示例工作簿；如果本机有自动存档，会优先恢复存档。

## 已实现

- egui 原生窗口、单色主题、系统中文字体发现与 CJK 回退、主题持久化
- 顶栏 / 工具栏 / 公式栏 / 页签栏 / 状态栏结构与 Web 版对齐（品牌标记、保存状态 pill、表名徽章、
  工具栏分组与合并/插入/删除下拉、颜色按钮色条、可点击 fx、页签颜色与关闭按钮、状态栏缩放控件）
- 单色网格软件图标：多尺寸 `.ico` 嵌入 exe，窗口/任务栏复用同一 128×128 图像
- Windows 版本资源、PerMonitorV2 DPI 感知、长路径 manifest
- 稀疏单元格存储、行高列宽轴、合并区、冻结窗格、四象限冻结、缩放
- 虚拟滚动网格、行列头、选区、活动单元格、滚动条、拖拽自动滚动
- 鼠标选择、整行/整列拖选、拖拽调整行高列宽（框选多行/多列时一起调整）、双击自动行高/列宽
- 键盘导航、Ctrl + 方向键跳转、Home/End、PageUp/Down
- 双击 / F2 / 直接输入编辑单元格；多行编辑与 Alt+Enter 换行
- 可编辑公式栏（与单元格共享编辑会话）、名称框输入 A1 / A1:B2 跳转
- 输入解析：数字、千分位、百分比、货币、日期、时间、布尔、公式
- 公式计算：formualizer（跨表引用、错误值、增量重算、惰性同步）
- 公式补全：从 formualizer 注册表生成函数列表，中文说明、分类、示例；
  ↑↓ 选择，Enter / Tab 插入，Esc 关闭
- 编辑公式时点选 / 拖选单元格插入引用，引用区域实时高亮
- 智能填充：填充柄拖拽、方向预览、自动滚动；数字/日期等差、`Item 1` 文本编号、
  公式相对引用平移；Ctrl+D / Ctrl+R 真实填充
- 格式：加粗、斜体、下划线、删除线、水平/垂直对齐、自动换行、字号、
  文字颜色、填充颜色、边框菜单、数字格式、格式刷、清除格式
- 撤销 / 重做、复制 / 剪切 / 粘贴（TSV，系统剪贴板，公式按偏移平移）；
  支持从 Excel 等外部程序直接 Ctrl+V 粘贴制表符/换行分隔的内容
- 查找替换：区分大小写、整格匹配、查找全部、上一个/下一个、替换、全部替换、
  当前工作表结果列表；网格只高亮当前匹配项（切换工作表后同步显示）
- 筛选菜单：表头漏斗、值搜索、全选/反选、已选计数、单列应用/清除；
  只为选中的列（未选列时为本表有内容的列）启用漏斗；首行标题自动识别，
  可在菜单中手动切换，无表头数据表不会漏掉第一行
- 区域对比：Ctrl 拖选两块同尺寸区域，按显示值比较并标记差异；支持跨工作表
  （先点击记录区域 A，切换工作表后再点击比较区域 B）
- 关联字段：工具栏建立/查看/删除关联，底部关系栏，Alt+点击跳转，
  Alt+← 返回（50 次历史），重复键多选，按文档序号缓存索引
- 排序、筛选、合并、冻结菜单；工作表新增 / 重命名 / 任意页签直接删除 / 颜色 / 切换
- xlsx 导入导出（值、公式、合并、列宽、行高、冻结、字体/字号/颜色/填充/边框、表颜色）
- 大文件 xlsx 完整解析失败时自动改用逐表流式读取，仍保留值、公式、样式、合并单元格、宽高与冻结；
  旧版 .xls / 加密工作簿会给出明确提示
- xlsx 多表勾选导入，替换当前工作簿或追加工作表；追加重名自动加后缀并改写公式表名
- CSV 导入（多文件多工作表，UTF-8 BOM / GBK，逗号/分号/制表符/竖线自动识别）与导出
- 拖拽 xlsx / CSV / `.gridsheet.gz` 到窗口导入
- `.gridsheet.gz` 存档导入导出，便于与 Web 版存档迁移
- 自动保存：用户数据目录下的 gzip JSON，原子写入，启动恢复，退出前 flush
- 20 万行压测数据生成（不参与自动保存）

## 尚未完成

完整的未完成功能、优先级、已知问题与验收清单见 **[TODO.md](TODO.md)**。

主要包括：

- xlsx 主题色 / tint 精确映射、Excel 内人工验证 `fullCalcOnLoad`
- 20 万行 60fps 自动基准、后台自动保存、加载遮罩
- 组件拆分、跨平台字体验证、Windows 图标/安装包

## 目录

```text
rust-client/
├─ Cargo.toml
├─ src/
│  ├─ main.rs              # 入口
│  ├─ app.rs               # 应用状态与界面
│  ├─ core/                # 纯数据层（可单测）
│  │  ├─ types.rs axis.rs sheet.rs workbook.rs style.rs history.rs
│  │  ├─ model.rs formula.rs formula_suggest.rs references.rs fill.rs
│  │  ├─ merge.rs format.rs clipboard.rs serialize.rs
│  │  └─ sample.rs benchmark.rs
│  ├─ render/              # 自绘网格与主题
│  ├─ ui/                  # 字体等外围 UI
│  └─ io/                  # xlsx / CSV / 存档 / 自动保存
└─ ...
```

## 测试

```bash
cd rust-client
cargo test
cargo check
```

当前覆盖：坐标轴、输入解析、日期序列、数字格式、稀疏表、结构平移、样式注册、公式、示例工作簿、CSV（编码/分隔符/多文件）、xlsx 多表与样式往返、存档序列化与 `.gridsheet.gz`、智能填充与公式平移、公式引用解析、公式补全、追加工作表与表名改写、关联清理、自然排序。

`cargo clippy --all-targets -- -D warnings`、`cargo fmt --check` 与 Rust CI（Windows + Linux）已配置。

手动性能回归：

```bash
cargo test --release benchmark_200k_generation_sort_filter -- --ignored --nocapture
```

Windows release 实测（本机）：20 万行 × 6 列生成 ≈ 209 ms，20 万行筛选 ≈ 70 ms，
10 万行排序 ≈ 689 ms。`strip = "symbols"` 后单文件 exe ≈ 40.1 MB，便携 zip ≈ 14.5 MB。

大文件 xlsx 导入回归（约 20 MB / 144 万单元格，release 约 5.2 s）：

```bash
GRIDSHEET_XLSX=../tmp/large-import.xlsx \
  cargo test --release large_xlsx_import -- --ignored --nocapture
```

单文件导入会直接移交读取结果，不再复制整份工作簿；第三方解析器 panic 会转为错误提示，
不会直接闪退。超过 800 万单元格的工作簿会中止导入并给出提示，避免内存耗尽。
超过 100 万单元格的工作簿会暂停自动保存（状态栏提示，可用 Ctrl+S 手动保存）。

正式便携包：

```powershell
pwsh -File scripts/build-release.ps1
# 输出 dist/GridSheet-<version>-windows-x64.zip
# 以及 dist/SHA256SUMS.txt
```

包内包含 `gridsheet.exe`（含图标/版本资源）、`README.md`、`LICENSE`、
`THIRD_PARTY.md`、`icon.png` 与 `VERSION.txt`。图标源文件在 `assets/`，
可用 `scripts/make-icon.ps1` 重新生成多尺寸 `.ico` 与运行时 RGBA。

## 许可

与仓库主体一致：GPL-3.0-or-later。formualizer 为 MIT/Apache-2.0，umya-spreadsheet 与 rust_xlsxwriter 均为宽松许可。
