//! 首次打开时的示例工作簿。

use crate::core::types::{Cell, CellStyle, CellValue, HAlign, NumberFormatId, VAlign};
use crate::core::workbook::Workbook;

pub fn create_sample_workbook() -> Workbook {
    let mut wb = Workbook::new(false);
    let header_style = wb.styles.intern(CellStyle {
        bold: Some(true),
        color: Some("#ffffff".into()),
        bg: Some("#111111".into()),
        h_align: Some(HAlign::Center),
        v_align: Some(VAlign::Middle),
        ..Default::default()
    });
    let title_style = wb.styles.intern(CellStyle {
        bold: Some(true),
        font_size: Some(16),
        v_align: Some(VAlign::Middle),
        ..Default::default()
    });
    let money_style = wb.styles.intern(CellStyle {
        num_fmt: Some(NumberFormatId::Currency),
        ..Default::default()
    });
    let percent_style = wb.styles.intern(CellStyle {
        num_fmt: Some(NumberFormatId::Percent),
        ..Default::default()
    });
    let int_style = wb.styles.intern(CellStyle {
        num_fmt: Some(NumberFormatId::Integer),
        ..Default::default()
    });
    let date_style = wb.styles.intern(CellStyle {
        num_fmt: Some(NumberFormatId::Date),
        ..Default::default()
    });
    let muted_style = wb.styles.intern(CellStyle {
        color: Some("#999999".into()),
        ..Default::default()
    });
    let bold_style = wb.styles.intern(CellStyle {
        bold: Some(true),
        ..Default::default()
    });

    {
        let sheet = wb.add_sheet(Some("销售报表"), None);
        sheet.freeze_rows = 2;
        sheet.col_axis.set_size(0, 120.0);
        sheet.col_axis.set_size(1, 150.0);
        sheet.col_axis.set_size(2, 90.0);
        sheet.col_axis.set_size(3, 110.0);
        sheet.col_axis.set_size(4, 130.0);
        sheet.col_axis.set_size(5, 100.0);
        sheet.row_axis.set_size(0, 40.0);
        sheet.row_axis.set_size(1, 34.0);

        sheet.set_raw(
            0,
            0,
            Some(Cell {
                v: Some(CellValue::Text("2026 年上半年销售概览".into())),
                s: Some(title_style),
                ..Default::default()
            }),
        );
        sheet.add_merge(crate::core::types::Range::new(0, 0, 0, 5));

        let headers = ["日期", "产品", "数量", "单价", "销售额", "占比"];
        for (i, header) in headers.iter().enumerate() {
            sheet.set_raw(
                1,
                i as u32,
                Some(Cell {
                    v: Some(CellValue::Text((*header).to_owned())),
                    s: Some(header_style),
                    ..Default::default()
                }),
            );
        }

        let products = [
            "无线耳机",
            "机械键盘",
            "显示器",
            "人体工学椅",
            "笔记本支架",
            "摄像头",
        ];
        let epoch = chrono::NaiveDate::from_ymd_opt(1899, 12, 30).unwrap();
        let base = chrono::NaiveDate::from_ymd_opt(2026, 1, 5).unwrap();
        for i in 0..24u32 {
            let r = i + 2;
            let date = base + chrono::Duration::days(i as i64 * 2);
            let serial = date.signed_duration_since(epoch).num_days() as f64;
            sheet.set_raw(
                r,
                0,
                Some(Cell {
                    v: Some(CellValue::Number(serial)),
                    s: Some(date_style),
                    ..Default::default()
                }),
            );
            sheet.set_raw(
                r,
                1,
                Some(Cell {
                    v: Some(CellValue::Text(
                        products[i as usize % products.len()].into(),
                    )),
                    ..Default::default()
                }),
            );
            sheet.set_raw(
                r,
                2,
                Some(Cell {
                    v: Some(CellValue::Number(8.0 + ((i * 7) % 25) as f64)),
                    s: Some(int_style),
                    ..Default::default()
                }),
            );
            sheet.set_raw(
                r,
                3,
                Some(Cell {
                    v: Some(CellValue::Number(39.0 + ((i * 13) % 900) as f64)),
                    ..Default::default()
                }),
            );
            sheet.set_raw(
                r,
                4,
                Some(Cell {
                    f: Some(format!("C{}*D{}", r + 1, r + 1)),
                    s: Some(money_style),
                    ..Default::default()
                }),
            );
        }
        sheet.set_raw(
            26,
            0,
            Some(Cell {
                v: Some(CellValue::Text("合计".into())),
                s: Some(bold_style),
                ..Default::default()
            }),
        );
        sheet.set_raw(
            26,
            4,
            Some(Cell {
                f: Some("SUM(E3:E26)".into()),
                s: Some(money_style),
                ..Default::default()
            }),
        );
        sheet.set_raw(
            27,
            0,
            Some(Cell {
                v: Some(CellValue::Text("平均单价".into())),
                s: Some(muted_style),
                ..Default::default()
            }),
        );
        sheet.set_raw(
            27,
            4,
            Some(Cell {
                f: Some("AVERAGE(D3:D26)".into()),
                s: Some(money_style),
                ..Default::default()
            }),
        );
        sheet.set_raw(
            28,
            0,
            Some(Cell {
                v: Some(CellValue::Text("最高销售额".into())),
                s: Some(muted_style),
                ..Default::default()
            }),
        );
        sheet.set_raw(
            28,
            4,
            Some(Cell {
                f: Some("MAX(E3:E26)".into()),
                s: Some(money_style),
                ..Default::default()
            }),
        );
        for r in 2..26u32 {
            sheet.set_raw(
                r,
                5,
                Some(Cell {
                    f: Some(format!("E{}/E27", r + 1)),
                    s: Some(percent_style),
                    ..Default::default()
                }),
            );
        }
    }

    {
        let title = wb.styles.intern(CellStyle {
            bold: Some(true),
            font_size: Some(18),
            ..Default::default()
        });
        let line_style = wb.styles.intern(CellStyle {
            wrap: Some(true),
            v_align: Some(VAlign::Middle),
            ..Default::default()
        });
        let help = wb.add_sheet(Some("使用说明"), None);
        help.col_axis.set_size(0, 620.0);
        help.row_axis.set_size(0, 46.0);
        help.set_raw(
            0,
            0,
            Some(Cell {
                v: Some(CellValue::Text("格子 · 原生 Rust 高性能表格编辑器".into())),
                s: Some(title),
                ..Default::default()
            }),
        );
        let lines = [
            "双击单元格或直接输入即可编辑，Enter 确认，Esc 取消。",
            "支持 Excel 公式：=SUM(A1:A10)、=IF(...)、跨表引用 ='销售报表'!E3。",
            "选中区域右下角的填充柄可拖拽，自动识别数字、日期与「Item 1」序列。",
            "Ctrl+C / Ctrl+V 与 Excel、Google Sheets 互通；Ctrl+Z 撤销，Ctrl+Y 重做。",
            "工具栏可设置字体样式、颜色、边框、数字格式，支持合并、冻结与排序。",
            "文件菜单可导入 / 导出 xlsx 与 CSV，编辑内容会自动保存到本地。",
        ];
        for (i, text) in lines.iter().enumerate() {
            let r = i as u32 + 2;
            help.set_raw(
                r,
                0,
                Some(Cell {
                    v: Some(CellValue::Text((*text).into())),
                    s: Some(line_style),
                    ..Default::default()
                }),
            );
            help.row_axis.set_size(r, 34.0);
        }
    }

    wb
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::model::EditorModel;

    #[test]
    fn sample_title_and_merges() {
        let wb = create_sample_workbook();
        let model = EditorModel::new(Some(wb));
        assert_eq!(
            model.display_text(model.sheet(), 0, 0),
            "2026 年上半年销售概览"
        );
        assert!(model.sheet().get_merge_at(0, 0).is_some());
        assert_eq!(model.display_text(model.sheet(), 2, 4), "¥312.00");
    }
}
