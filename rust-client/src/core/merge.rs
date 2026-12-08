//! 追加导入工作表：重名自动加后缀，并改写公式中的表名引用。
//!
//! 与 Web 版 `src/core/merge.ts` 对齐：复制单元格、样式、合并、冻结、
//! 行列尺寸与工作表颜色；关联不参与导入。

use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;

use crate::core::sheet::Sheet;
use crate::core::types::Cell;
use crate::core::workbook::{Workbook, sanitize_sheet_name};

static QUOTED_SHEET_REF: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"'((?:[^']|'')+)'!").expect("valid quoted sheet ref"));
static BARE_SHEET_REF: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(^|[^\p{L}\p{N}_.'])([\p{L}_][\p{L}\p{N}_.]*)!").expect("valid bare sheet ref")
});

/// 改写公式中的表名引用。只处理 `Sheet!A1` 与 `'Sheet Name'!A1`。
pub fn rewrite_sheet_refs(formula: &str, renames: &HashMap<String, String>) -> String {
    if renames.is_empty() {
        return formula.to_owned();
    }
    let quoted = QUOTED_SHEET_REF.replace_all(formula, |caps: &regex::Captures<'_>| {
        let raw = caps.get(1).map(|m| m.as_str()).unwrap_or("");
        let name = raw.replace("''", "'");
        match renames.get(&name) {
            Some(next) => format!("'{}'!", next.replace('\'', "''")),
            None => caps
                .get(0)
                .map(|m| m.as_str().to_owned())
                .unwrap_or_default(),
        }
    });
    BARE_SHEET_REF
        .replace_all(&quoted, |caps: &regex::Captures<'_>| {
            let prefix = caps.get(1).map(|m| m.as_str()).unwrap_or("");
            let name = caps.get(2).map(|m| m.as_str()).unwrap_or("");
            match renames.get(name) {
                Some(next) => format!("{prefix}'{}'!", next.replace('\'', "''")),
                None => caps
                    .get(0)
                    .map(|m| m.as_str().to_owned())
                    .unwrap_or_default(),
            }
        })
        .into_owned()
}

/// 把 `source` 中指定的工作表复制到 `target` 末尾，返回新工作表 id。
///
/// `sheet_ids` 为空时复制全部工作表；顺序按 `sheet_ids`，不存在或重复的 id 会被忽略。
pub fn append_sheets(
    target: &mut Workbook,
    source: &Workbook,
    sheet_ids: &[String],
) -> Vec<String> {
    let mut selected: Vec<&Sheet> = if sheet_ids.is_empty() {
        source.sheets.iter().collect()
    } else {
        let mut seen = HashSet::new();
        sheet_ids
            .iter()
            .filter(|id| seen.insert((*id).clone()))
            .filter_map(|id| source.sheet_by_id(id))
            .collect()
    };
    if selected.is_empty() {
        return Vec::new();
    }

    let mut reserved: HashSet<String> = target
        .sheets
        .iter()
        .map(|sheet| sheet.name.to_lowercase())
        .collect();
    let mut renames: HashMap<String, String> = HashMap::new();
    let mut names = Vec::with_capacity(selected.len());
    for sheet in &selected {
        let next = reserve_name(&sheet.name, &mut reserved);
        if next != sheet.name {
            renames.insert(sheet.name.clone(), next.clone());
        }
        names.push(next);
    }

    let mut created = Vec::with_capacity(selected.len());
    for (sheet, name) in selected.drain(..).zip(names) {
        let mut cells: Vec<(u32, u32, Cell)> = Vec::with_capacity(sheet.cells.len());
        for (key, cell) in &sheet.cells {
            let mut next = cell.clone();
            if let Some(formula) = &cell.f {
                next.f = Some(rewrite_sheet_refs(formula, &renames));
            }
            if let Some(style_id) = cell.s {
                next.s = Some(
                    target
                        .styles
                        .intern(source.styles.get(Some(style_id)).clone()),
                );
            }
            if !next.is_empty() {
                cells.push((
                    crate::core::types::key_row(*key),
                    crate::core::types::key_col(*key),
                    next,
                ));
            }
        }

        let id = target.add_sheet(Some(&name), None).id.clone();
        if let Some(dst) = target.sheet_by_id_mut(&id) {
            dst.color = sheet.color.clone();
            dst.freeze_rows = sheet.freeze_rows;
            dst.freeze_cols = sheet.freeze_cols;
            for (r, c, cell) in cells {
                dst.set_raw(r, c, Some(cell));
            }
            dst.set_merges(sheet.merges.clone());
            dst.col_axis
                .load(sheet.col_axis.overrides().iter().map(|(k, v)| (*k, *v)));
            dst.row_axis
                .load(sheet.row_axis.overrides().iter().map(|(k, v)| (*k, *v)));
        }
        created.push(id);
    }
    created
}

fn reserve_name(base: &str, reserved: &mut HashSet<String>) -> String {
    let base = sanitize_sheet_name(base);
    let base = if base.is_empty() {
        "工作表".to_owned()
    } else {
        base
    };
    if reserved.insert(base.to_lowercase()) {
        return base;
    }
    let mut i = 2;
    loop {
        let candidate = format!("{base} ({i})");
        if reserved.insert(candidate.to_lowercase()) {
            return candidate;
        }
        i += 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::types::{CellStyle, Range, StylePatch, merge_style};
    use crate::core::workbook::Workbook;

    #[test]
    fn rewrites_quoted_and_bare_sheet_refs() {
        let mut renames = HashMap::new();
        renames.insert("Data".to_owned(), "Data (2)".to_owned());
        renames.insert("My Sheet".to_owned(), "My Sheet (2)".to_owned());
        assert_eq!(
            rewrite_sheet_refs("SUM(Data!A1)+'My Sheet'!B2", &renames),
            "SUM('Data (2)'!A1)+'My Sheet (2)'!B2"
        );
        assert_eq!(
            rewrite_sheet_refs("'It''s'!A1", &HashMap::new()),
            "'It''s'!A1"
        );
    }

    #[test]
    fn append_renames_and_rewrites_formulas() {
        let mut target = Workbook::new(true);
        target.sheets[0].name = "Data".to_owned();

        let mut source = Workbook::new(true);
        let mut styles = source.styles;
        let bold = styles.intern(merge_style(
            None,
            &StylePatch {
                bold: Some(true),
                ..Default::default()
            },
        ));
        source = Workbook::from_sheets(
            vec![{
                let mut sheet = crate::core::sheet::Sheet::new("src1", "Data");
                sheet.set_raw(
                    0,
                    0,
                    Some(Cell {
                        f: Some("SUM(Data!A1:B2)".to_owned()),
                        s: Some(bold),
                        ..Default::default()
                    }),
                );
                sheet.add_merge(Range::new(0, 0, 1, 1));
                sheet.freeze_rows = 1;
                sheet.col_axis.set_size(0, 160.0);
                sheet
            }],
            styles,
        );

        let created = append_sheets(&mut target, &source, &["src1".to_owned()]);
        assert_eq!(created.len(), 1);
        let dst = target.sheet_by_id(&created[0]).unwrap();
        assert_eq!(dst.name, "Data (2)");
        assert_eq!(dst.freeze_rows, 1);
        assert_eq!(dst.col_axis.size(0), 160.0);
        assert_eq!(
            dst.get(0, 0).unwrap().f.as_deref(),
            Some("SUM('Data (2)'!A1:B2)")
        );
        assert!(target.styles.get(dst.get(0, 0).unwrap().s).bold());
        assert_eq!(dst.merges, vec![Range::new(0, 0, 1, 1)]);
    }

    #[test]
    fn append_empty_selection_is_noop() {
        let mut target = Workbook::new(true);
        let source = Workbook::default();
        assert!(append_sheets(&mut target, &source, &[]).len() == 1);
        assert!(append_sheets(&mut target, &source, &["missing".to_owned()]).is_empty());
        assert!(CellStyle::default().is_empty());
    }
}
