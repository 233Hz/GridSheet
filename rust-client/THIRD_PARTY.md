# 第三方依赖许可

GridSheet Rust 客户端整体按 **GPL-3.0-or-later** 发布。主要第三方依赖：

| 依赖 | 许可 | 用途 |
| --- | --- | --- |
| eframe / egui / epaint | MIT OR Apache-2.0 | 原生窗口与即时模式 UI |
| egui-phosphor | MIT OR Apache-2.0 | 图标字体 |
| formualizer | MIT OR Apache-2.0 | 公式解析与计算引擎 |
| umya-spreadsheet | MIT | xlsx 读取 |
| rust_xlsxwriter | MIT OR Apache-2.0 | xlsx 写入 |
| arboard | MIT OR Apache-2.0 | 系统剪贴板 |
| rfd | MIT | 原生文件对话框 |
| serde / serde_json | MIT OR Apache-2.0 | 存档序列化 |
| flate2 | MIT OR Apache-2.0 | gzip 存档 |
| regex | MIT OR Apache-2.0 | 公式引用与表名改写 |
| encoding_rs | Apache-2.0 OR MIT | CSV GBK 解码 |
| chrono | MIT OR Apache-2.0 | 日期时间 |
| directories | MIT OR Apache-2.0 | 用户数据目录 |
| fontdb | MIT | 系统中文字体发现 |
| anyhow / thiserror | MIT OR Apache-2.0 | 错误处理 |

完整依赖树与版本以 `Cargo.lock` 为准；各依赖原始许可文本见其 crate 包内 `LICENSE*` 文件。
