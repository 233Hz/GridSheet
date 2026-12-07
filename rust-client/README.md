# GridSheet Rust 客户端

GridSheet 的原生 Rust 桌面客户端（egui + formualizer + umya-spreadsheet / rust_xlsxwriter）。
现有 Web 版仍在仓库根目录，两者互不影响。

## 运行

需要 Rust 1.95+：

```bash
cd rust-client
cargo run
```

首次启动会载入示例工作簿；如果本机有自动存档，会优先恢复存档。

## 已实现（首个里程碑）

- egui 原生窗口、单色主题、系统中文字体发现与 CJK 回退
- 稀疏单元格存储、行高列宽轴、合并区、冻结窗格
- 虚拟滚动网格、行列头、选区、活动单元格、四象限冻结、缩放
- 鼠标选择、整行/整列拖选、拖拽调整行高列宽、双击自动列宽、滚动条
- 键盘导航、Ctrl + 方向键跳转、Home/End、PageUp/Down
- 双击 / F2 / 直接输入编辑单元格；公式栏显示当前输入
- 输入解析：数字、千分位、百分比、货币、日期、时间、布尔、公式
- 公式计算：formualizer（跨表引用、错误值、增量重算、惰性同步）
- 格式：加粗、斜体、下划线、删除线、字号、颜色、填充、对齐、数字格式、边框
- 撤销 / 重做、复制 / 剪切 / 粘贴（TSV，系统剪贴板）
- 排序、筛选、合并、冻结、格式刷入口
- 工作表新增 / 删除 / 颜色 / 切换
- xlsx 导入导出（值、公式、合并、列宽、行高、冻结、常用样式、表颜色）
- CSV 导入（多文件多工作表）与导出
- 自动保存：用户数据目录下的 gzip JSON，原子写入，启动恢复
- 20 万行压测数据生成（不参与自动保存）

## 尚未完成（后续里程碑）

- 查找替换、区域对比、关联字段、格式刷完整交互、填充柄拖拽
- 公式函数补全下拉、中文函数说明、公式点选引用
- 筛选菜单、查找结果列表、导入工作表选择对话框
- 更完整的 xlsx 样式映射（主题色、tint、全部边框样式）
- 性能基准与 60fps 自动验收、打包安装器、CI

## 目录

```text
rust-client/
├─ Cargo.toml
├─ src/
│  ├─ main.rs              # 入口
│  ├─ app.rs               # 应用状态与界面
│  ├─ core/                # 纯数据层（可单测）
│  │  ├─ types.rs axis.rs sheet.rs workbook.rs style.rs history.rs
│  │  ├─ model.rs formula.rs format.rs clipboard.rs serialize.rs
│  │  └─ sample.rs benchmark.rs
│  ├─ render/              # 自绘网格与主题
│  ├─ ui/                  # 字体等外围 UI
│  └─ io/                  # xlsx / CSV / 自动保存
└─ ...
```

## 测试

```bash
cd rust-client
cargo test
cargo check
```

当前覆盖：坐标轴、输入解析、日期序列、数字格式、稀疏表、结构平移、样式注册、公式、示例工作簿、CSV、xlsx 往返、存档序列化。

## 许可

与仓库主体一致：GPL-3.0-or-later。formualizer 为 MIT/Apache-2.0，umya-spreadsheet 与 rust_xlsxwriter 均为宽松许可。
