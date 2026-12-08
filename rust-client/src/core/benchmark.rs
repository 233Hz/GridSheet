//! 压测工作簿：20 万行 × 6 列，只写字面值。

use crate::core::types::{Cell, CellStyle, CellValue, HAlign, NumberFormatId, VAlign};
use crate::core::workbook::Workbook;

pub fn create_benchmark_workbook(rows: u32) -> Workbook {
    let mut wb = Workbook::new(false);
    let header_style = wb.styles.intern(CellStyle {
        bold: Some(true),
        color: Some("#ffffff".into()),
        bg: Some("#0f172a".into()),
        h_align: Some(HAlign::Center),
        v_align: Some(VAlign::Middle),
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
    let money_style = wb.styles.intern(CellStyle {
        num_fmt: Some(NumberFormatId::Currency),
        ..Default::default()
    });

    let sheet = wb.add_sheet(Some("压测 20 万行"), None);
    let headers = ["编号", "日期", "地区", "销售额", "成本", "利润"];
    for (c, header) in headers.iter().enumerate() {
        sheet.set_raw(
            0,
            c as u32,
            Some(Cell {
                v: Some(CellValue::Text((*header).to_owned())),
                s: Some(header_style),
                ..Default::default()
            }),
        );
    }
    sheet.row_axis.set_size(0, 30.0);
    sheet.freeze_rows = 1;
    for (c, width) in [90.0, 110.0, 100.0, 130.0, 130.0, 130.0].iter().enumerate() {
        sheet.col_axis.set_size(c as u32, *width);
    }

    let regions = ["华东", "华北", "华南", "西南", "东北", "西北", "华中"];
    let day_base = chrono::NaiveDate::from_ymd_opt(2024, 1, 1)
        .unwrap()
        .signed_duration_since(chrono::NaiveDate::from_ymd_opt(1899, 12, 30).unwrap())
        .num_days() as f64;

    for i in 0..rows {
        let r = i + 1;
        let amount = 120.0 + ((i * 37) % 8800) as f64 + ((i % 13) as f64 * 9.5);
        let cost = amount * (0.45 + ((i % 9) as f64 / 40.0));
        sheet.set_raw(
            r,
            0,
            Some(Cell {
                v: Some(CellValue::Number(i as f64 + 1.0)),
                s: Some(int_style),
                ..Default::default()
            }),
        );
        sheet.set_raw(
            r,
            1,
            Some(Cell {
                v: Some(CellValue::Number(day_base + (i % 900) as f64)),
                s: Some(date_style),
                ..Default::default()
            }),
        );
        sheet.set_raw(
            r,
            2,
            Some(Cell {
                v: Some(CellValue::Text(
                    regions[i as usize % regions.len()].to_owned(),
                )),
                ..Default::default()
            }),
        );
        sheet.set_raw(
            r,
            3,
            Some(Cell {
                v: Some(CellValue::Number((amount * 100.0).round() / 100.0)),
                s: Some(money_style),
                ..Default::default()
            }),
        );
        sheet.set_raw(
            r,
            4,
            Some(Cell {
                v: Some(CellValue::Number((cost * 100.0).round() / 100.0)),
                s: Some(money_style),
                ..Default::default()
            }),
        );
        sheet.set_raw(
            r,
            5,
            Some(Cell {
                v: Some(CellValue::Number(((amount - cost) * 100.0).round() / 100.0)),
                s: Some(money_style),
                ..Default::default()
            }),
        );
    }
    wb
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::model::EditorModel;
    use crate::core::types::Range;
    use std::collections::HashSet;
    use std::time::Instant;

    /// 手动性能回归：`cargo test --release benchmark -- --ignored --nocapture`
    #[test]
    #[ignore = "manual performance regression"]
    fn benchmark_200k_generation_sort_filter() {
        let start = Instant::now();
        let workbook = create_benchmark_workbook(200_000);
        let generation = start.elapsed();
        assert_eq!(workbook.sheets[0].cells.len(), 1_200_006);
        println!("generation 200k x 6: {generation:?}");

        let mut model = EditorModel::new(Some(workbook));
        let start = Instant::now();
        let mut keep = HashSet::new();
        keep.insert("华东".to_owned());
        keep.insert("华南".to_owned());
        model.set_filter(Range::new(0, 0, 200_000, 5));
        model.set_filter_condition(2, Some(keep));
        let filter = start.elapsed();
        println!("filter 200k rows: {filter:?}");

        let start = Instant::now();
        model.sort_range(Range::new(1, 0, 100_000, 5), 3, true);
        let sort = start.elapsed();
        println!("sort 100k rows: {sort:?}");

        assert!(
            generation.as_secs() < 30,
            "generation too slow: {generation:?}"
        );
        assert!(filter.as_secs() < 60, "filter too slow: {filter:?}");
        assert!(sort.as_secs() < 120, "sort too slow: {sort:?}");
    }
}
