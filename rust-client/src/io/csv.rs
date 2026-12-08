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
        .map(|_| {
            // used_bounds 需要 &mut；这里用单元格键估算范围内最大值。
            let mut max_row = 0u32;
            let mut max_col = 0u32;
            for key in sheet.cells.keys() {
                max_row = max_row.max(crate::core::types::key_row(*key));
                max_col = max_col.max(crate::core::types::key_col(*key));
            }
            (max_row, max_col)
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

/// 读取 CSV 字节：优先 UTF-8（含 BOM），失败时回退 GBK。
pub fn decode_csv_bytes(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => text.to_owned(),
        Err(_) => {
            let (text, _, _) = encoding_rs::GBK.decode(bytes);
            text.into_owned()
        }
    }
}

/// 识别分隔符：取首行引号外出现次数最多的候选。
pub fn detect_delimiter(text: &str) -> char {
    let mut counts = [0usize; 4];
    let candidates = [',', ';', '\t', '|'];
    let mut quoted = false;
    for ch in text.chars() {
        if ch == '"' {
            quoted = !quoted;
            continue;
        }
        if quoted {
            continue;
        }
        if ch == '\n' || ch == '\r' {
            break;
        }
        if let Some(index) = candidates.iter().position(|candidate| *candidate == ch) {
            counts[index] += 1;
        }
    }
    let (index, count) = counts
        .iter()
        .enumerate()
        .max_by_key(|(_, count)| **count)
        .unwrap_or((0, &0));
    if *count > 0 { candidates[index] } else { ',' }
}

pub fn import_csv_file(path: &Path, sheet_name: Option<&str>) -> anyhow::Result<Workbook> {
    let bytes = fs::read(path)?;
    let text = decode_csv_bytes(&bytes);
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
    import_csv_text_with_delimiter(text, sheet_name, detect_delimiter(text))
}

pub fn import_csv_text_with_delimiter(text: &str, sheet_name: &str, delimiter: char) -> Workbook {
    let rows = parse_delimited(text, delimiter);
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
        let bytes = fs::read(path)?;
        let text = decode_csv_bytes(&bytes);
        let name = path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("CSV {}", i + 1));
        let rows = parse_delimited(&text, detect_delimiter(&text));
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

    #[test]
    fn detects_delimiter_and_decodes_encodings() {
        assert_eq!(detect_delimiter("a;b;c\n1;2;3"), ';');
        assert_eq!(detect_delimiter("a\tb\n1\t2"), '\t');
        assert_eq!(detect_delimiter("\"a,b\";c\n1;2"), ';');
        let bom = b"\xEF\xBB\xBFa,b\n1,2".to_vec();
        assert_eq!(decode_csv_bytes(&bom), "a,b\n1,2");
        let (gbk, _, _) = encoding_rs::GBK.encode("姓名,年龄\n张三,20");
        assert_eq!(decode_csv_bytes(&gbk), "姓名,年龄\n张三,20");
    }

    #[test]
    fn imports_semicolon_csv() {
        let wb = import_csv_text("名称;数量\n苹果;3", "分号");
        let model = EditorModel::new(Some(wb));
        assert_eq!(model.display_text(model.sheet(), 0, 0), "名称");
        assert_eq!(model.display_text(model.sheet(), 1, 1), "3");
    }

    #[test]
    fn imports_multiple_files_with_mixed_encodings() {
        let dir = tempfile::tempdir().unwrap();
        let utf8 = dir.path().join("甲.csv");
        std::fs::write(&utf8, "a,b\n1,2").unwrap();
        let gbk_path = dir.path().join("乙.csv");
        let (gbk, _, _) = encoding_rs::GBK.encode("姓名;城市\n张三;上海");
        std::fs::write(&gbk_path, &gbk[..]).unwrap();
        let workbook = import_csv_files(&[utf8, gbk_path]).unwrap();
        assert_eq!(workbook.sheets.len(), 2);
        assert_eq!(workbook.sheets[1].name, "乙");
        let model = EditorModel::new(Some(workbook));
        let second = model.workbook.sheets[1].id.clone();
        assert_eq!(
            model.display_text(model.workbook.sheet_by_id(&second).unwrap(), 1, 0),
            "张三"
        );
        assert_eq!(
            model.display_text(model.workbook.sheet_by_id(&second).unwrap(), 1, 1),
            "上海"
        );
    }
}
