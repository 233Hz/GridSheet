//! CSV 导入导出。

use std::fs;
use std::path::Path;

use crate::core::clipboard::parse_delimited;
use crate::core::format::parse_input;
use crate::core::model::EditorModel;
use crate::core::sheet::Sheet;
use crate::core::style::StyleRegistry;
use crate::core::types::merge_style;
use crate::core::workbook::Workbook;

pub fn export_csv(model: &EditorModel) -> String {
    let sheet = model.sheet();
    let bounds = model
        .workbook
        .sheet_by_id(&model.active_sheet_id)
        .map(|_| ())
        .and_then(|_| {
            // used_bounds 需要 &mut；这里用单元格键估算范围内最大值。
            let mut max_row = 0u32;
            let mut max_col = 0u32;
            for key in sheet.cells.keys() {
                max_row = max_row.max(crate::core::types::key_row(*key));
                max_col = max_col.max(crate::core::types::key_col(*key));
            }
            Some((max_row, max_col))
        });
    let Some((max_row, max_col)) = bounds else {
        return String::new();
    };
    let mut lines = Vec::new();
    for r in 0..=max_row {
        let mut fields = Vec::new();
        for c in 0..=max_col {
            let text = model.display_text(sheet, r, c);
            fields.push(csv_field(&text));
        }
        lines.push(fields.join(","));
    }
    lines.join("\r\n")
}

fn csv_field(text: &str) -> String {
    if text.chars().any(|ch| matches!(ch, ',' | '"' | '\n' | '\r')) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text.to_owned()
    }
}

pub fn import_csv_file(path: &Path, sheet_name: Option<&str>) -> anyhow::Result<Workbook> {
    let text = fs::read_to_string(path)?;
    let name = sheet_name
        .map(str::to_owned)
        .or_else(|| {
            path.file_stem()
                .and_then(|stem| stem.to_str())
                .map(str::to_owned)
        })
        .unwrap_or_else(|| "CSV 导入".to_owned());
    Ok(import_csv_text(&text, &name))
}

pub fn import_csv_text(text: &str, sheet_name: &str) -> Workbook {
    let rows = parse_delimited(text, ',');
    let mut styles = StyleRegistry::default();
    let mut sheet = Sheet::new("s1", sheet_name);
    for (r, row) in rows.iter().enumerate() {
        for (c, field) in row.iter().enumerate() {
            if field.is_empty() {
                continue;
            }
            let parsed = parse_input(field);
            let Some(mut cell) = parsed.cell else {
                continue;
            };
            if let Some(patch) = parsed.style {
                cell.s = Some(styles.intern(merge_style(None, &patch)));
            }
            if !cell.is_empty() {
                sheet.set_raw(r as u32, c as u32, Some(cell));
            }
        }
    }
    Workbook::from_sheets(vec![sheet], styles)
}

pub fn import_csv_files(paths: &[std::path::PathBuf]) -> anyhow::Result<Workbook> {
    if paths.is_empty() {
        anyhow::bail!("没有选择 CSV 文件");
    }
    let mut styles = StyleRegistry::default();
    let mut sheets = Vec::new();
    for (i, path) in paths.iter().enumerate() {
        let text = fs::read_to_string(path)?;
        let name = path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("CSV {}", i + 1));
        let rows = parse_delimited(&text, ',');
        let mut sheet = Sheet::new(format!("s{}", i + 1), name);
        for (r, row) in rows.iter().enumerate() {
            for (c, field) in row.iter().enumerate() {
                if field.is_empty() {
                    continue;
                }
                let parsed = parse_input(field);
                let Some(mut cell) = parsed.cell else {
                    continue;
                };
                if let Some(patch) = parsed.style {
                    cell.s = Some(styles.intern(merge_style(None, &patch)));
                }
                if !cell.is_empty() {
                    sheet.set_raw(r as u32, c as u32, Some(cell));
                }
            }
        }
        sheets.push(sheet);
    }
    Ok(Workbook::from_sheets(sheets, styles))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_import_export() {
        let wb = import_csv_text("a,b\n1,2.5\n\"x, y\",TRUE", "测试");
        let model = EditorModel::new(Some(wb));
        let text = export_csv(&model);
        assert!(text.contains("a,b"));
        assert!(text.contains("\"x, y\",TRUE"));
    }
}
