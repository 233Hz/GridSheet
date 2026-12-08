//! 智能填充：等差序列、文本编号、日期序列与公式相对引用平移。
//!
//! 与 Web 版 `src/core/fill.ts` 对齐：只生成源区域之外的扩展部分，
//! 由 `EditorModel` 统一写入，保证撤销/重做与公式引擎同步。

use std::sync::LazyLock;

use regex::Regex;

use crate::core::types::{Cell, CellValue, MAX_COLS, MAX_ROWS, Range, col_label};

static TEXT_PATTERN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(.*?)(\d+)(\D*)$").expect("valid text pattern"));

/// 填充草稿：目标单元格位置与要写入的单元格。
#[derive(Clone, Debug, PartialEq)]
pub struct FillDraft {
    pub r: u32,
    pub c: u32,
    pub cell: Option<Cell>,
}

/// 公式相对引用平移：`A1+B$2` 下移一行得到 `A2+B$2`。
///
/// 跳过字符串字面量，避免误改 `"A1"`；函数名（如 `LOG10`）不会被当作引用。
pub fn translate_formula(formula: &str, dr: i64, dc: i64) -> String {
    if formula.is_empty() || (dr == 0 && dc == 0) {
        return formula.to_owned();
    }
    let mut out = String::with_capacity(formula.len());
    let mut in_string = false;
    let mut segment = String::new();
    for ch in formula.chars() {
        if ch == '"' {
            if in_string {
                segment.push(ch);
                out.push_str(&segment);
                segment.clear();
                in_string = false;
            } else {
                out.push_str(&translate_segment(&segment, dr, dc));
                segment.clear();
                segment.push(ch);
                in_string = true;
            }
        } else {
            segment.push(ch);
        }
    }
    if in_string {
        out.push_str(&segment);
    } else {
        out.push_str(&translate_segment(&segment, dr, dc));
    }
    out
}

fn translate_segment(segment: &str, dr: i64, dc: i64) -> String {
    let chars: Vec<char> = segment.chars().collect();
    let n = chars.len();
    let mut out = String::with_capacity(segment.len());
    let mut i = 0;
    while i < n {
        let Some((end, text)) = parse_reference(&chars, i, dr, dc) else {
            out.push(chars[i]);
            i += 1;
            continue;
        };
        out.push_str(&text);
        i = end;
    }
    out
}

fn is_ref_boundary(ch: char, before: bool) -> bool {
    if before {
        !(ch.is_ascii_alphanumeric() || ch == '_' || ch == '$' || ch == '!')
    } else {
        !(ch.is_ascii_alphanumeric() || ch == '_' || ch == '(')
    }
}

/// 从 `start` 尝试解析一个 A1 引用，返回 (结束位置, 平移后的文本)。
fn parse_reference(chars: &[char], start: usize, dr: i64, dc: i64) -> Option<(usize, String)> {
    let n = chars.len();
    if start > 0 && !is_ref_boundary(chars[start - 1], true) {
        return None;
    }
    let mut j = start;
    let col_abs = chars[j] == '$';
    if col_abs {
        j += 1;
    }
    let letters_start = j;
    while j < n && chars[j].is_ascii_alphabetic() && j - letters_start < 3 {
        j += 1;
    }
    let letters_end = j;
    if letters_end == letters_start {
        return None;
    }
    if j < n && chars[j].is_ascii_alphabetic() {
        return None;
    }
    let mut col: i64 = 0;
    for ch in &chars[letters_start..letters_end] {
        col = col * 26 + (*ch as u8 - b'A' + 1) as i64;
    }
    let row_abs = j < n && chars[j] == '$';
    if row_abs {
        j += 1;
    }
    let digits_start = j;
    while j < n && chars[j].is_ascii_digit() && j - digits_start < 7 {
        j += 1;
    }
    let digits_end = j;
    if digits_end == digits_start {
        return None;
    }
    if j < n && chars[j].is_ascii_digit() {
        return None;
    }
    if j < n && !is_ref_boundary(chars[j], false) {
        return None;
    }
    let row_text: String = chars[digits_start..digits_end].iter().collect();
    let mut row: i64 = row_text.parse().ok()?;
    if !col_abs {
        col += dc;
    }
    if !row_abs {
        row += dr;
    }
    if row < 1 || col < 1 || row > MAX_ROWS as i64 || col > MAX_COLS as i64 {
        return Some((j, "#REF!".to_owned()));
    }
    let text = format!(
        "{}{}{}{}",
        if col_abs { "$" } else { "" },
        col_label((col - 1) as u32),
        if row_abs { "$" } else { "" },
        row
    );
    Some((j, text))
}

fn numeric_series(values: &[f64], count: usize) -> Option<Vec<f64>> {
    if values.is_empty() {
        return None;
    }
    if values.len() == 1 {
        return Some((0..count).map(|i| values[0] + (i + 1) as f64).collect());
    }
    let step = (values[values.len() - 1] - values[0]) / (values.len() as f64 - 1.0);
    let tolerance = 1e-9 * step.abs().max(1.0);
    for i in 1..values.len() {
        if (values[i] - values[i - 1] - step).abs() > tolerance {
            return None;
        }
    }
    let last = values[values.len() - 1];
    Some((0..count).map(|i| last + step * (i + 1) as f64).collect())
}

struct TextPattern {
    prefix: String,
    suffix: String,
    numbers: Vec<i64>,
    width: usize,
}

fn text_pattern(values: &[&str]) -> Option<TextPattern> {
    let mut pattern: Option<TextPattern> = None;
    for value in values {
        let caps = TEXT_PATTERN.captures(value)?;
        let prefix = caps.get(1).map(|m| m.as_str()).unwrap_or("");
        let digits = caps.get(2)?.as_str();
        let number = digits.parse::<i64>().ok()?;
        let suffix = caps.get(3).map(|m| m.as_str()).unwrap_or("");
        match &mut pattern {
            None => {
                pattern = Some(TextPattern {
                    prefix: prefix.to_owned(),
                    suffix: suffix.to_owned(),
                    numbers: vec![number],
                    width: digits.len(),
                });
            }
            Some(pattern) => {
                if pattern.prefix != prefix || pattern.suffix != suffix {
                    return None;
                }
                pattern.numbers.push(number);
                pattern.width = digits.len();
            }
        }
    }
    pattern
}

/// 给定一组原始单元格，生成后续 `count` 个值。
///
/// 支持数字等差、日期（序列号）等差、文本编号（`Item 1`）、
/// 公式相对平移与普通循环复制。
pub fn extrapolate(source: &[Option<Cell>], count: usize, dr: i64, dc: i64) -> Vec<Option<Cell>> {
    if count == 0 || source.is_empty() {
        return Vec::new();
    }

    let plain: Vec<Option<&Cell>> = source
        .iter()
        .map(|cell| cell.as_ref().filter(|cell| cell.f.is_none()))
        .collect();
    let all_numbers = plain.iter().all(|cell| {
        matches!(
            cell.and_then(|cell| cell.v.as_ref()),
            Some(CellValue::Number(_))
        )
    });
    if all_numbers {
        let values: Vec<f64> = plain
            .iter()
            .filter_map(|cell| cell.and_then(|cell| cell.v.as_ref()))
            .filter_map(CellValue::as_number)
            .collect();
        if let Some(series) = numeric_series(&values, count) {
            let style = source
                .last()
                .and_then(|cell| cell.as_ref())
                .and_then(|c| c.s);
            return series
                .into_iter()
                .map(|value| {
                    Some(Cell {
                        v: Some(CellValue::Number(value)),
                        f: None,
                        s: style,
                    })
                })
                .collect();
        }
    }

    let all_strings = plain.iter().all(|cell| {
        matches!(
            cell.and_then(|cell| cell.v.as_ref()),
            Some(CellValue::Text(_))
        )
    });
    if all_strings {
        let values: Vec<&str> = plain
            .iter()
            .filter_map(|cell| cell.and_then(|cell| cell.v.as_ref()))
            .filter_map(CellValue::as_text)
            .collect();
        if let Some(pattern) = text_pattern(&values)
            && let Some(series) = numeric_series(
                &pattern
                    .numbers
                    .iter()
                    .map(|n| *n as f64)
                    .collect::<Vec<_>>(),
                count,
            )
        {
            let digits = pattern.width.max(1);
            let style = source
                .last()
                .and_then(|cell| cell.as_ref())
                .and_then(|c| c.s);
            return series
                .into_iter()
                .map(|value| {
                    let number = value.round() as i64;
                    let number_text = format!("{number:0width$}", width = digits);
                    let text = format!("{}{}{}", pattern.prefix, number_text, pattern.suffix);
                    Some(Cell {
                        v: Some(CellValue::Text(text)),
                        f: None,
                        s: style,
                    })
                })
                .collect();
        }
    }

    let mut out = Vec::with_capacity(count);
    for i in 0..count {
        let template = source[i % source.len()].as_ref();
        let Some(template) = template else {
            out.push(None);
            continue;
        };
        if let Some(formula) = &template.f {
            let steps = (i / source.len() + 1) as i64;
            out.push(Some(Cell {
                v: None,
                f: Some(translate_formula(formula, dr * steps, dc * steps)),
                s: template.s,
            }));
        } else {
            out.push(Some(Cell {
                v: template.v.clone(),
                f: None,
                s: template.s,
            }));
        }
    }
    out
}

/// 根据源区域与拖拽目标区域计算填充结果（只返回扩展部分）。
pub fn compute_fill<F>(source: Range, target: Range, get_cell: F) -> Vec<FillDraft>
where
    F: Fn(u32, u32) -> Option<Cell>,
{
    let mut drafts = Vec::new();
    let vertical = target.r2 > source.r2 || target.r1 < source.r1;
    if vertical {
        let down = target.r2 > source.r2;
        let count = if down {
            target.r2.saturating_sub(source.r2) as usize
        } else {
            source.r1.saturating_sub(target.r1) as usize
        };
        if count == 0 {
            return drafts;
        }
        for c in source.c1..=source.c2 {
            let mut values: Vec<Option<Cell>> =
                (source.r1..=source.r2).map(|r| get_cell(r, c)).collect();
            if !down {
                values.reverse();
            }
            let generated = extrapolate(&values, count, if down { 1 } else { -1 }, 0);
            for (i, cell) in generated.into_iter().enumerate() {
                let r = if down {
                    source.r2 + 1 + i as u32
                } else {
                    source.r1 - 1 - i as u32
                };
                drafts.push(FillDraft { r, c, cell });
            }
        }
        return drafts;
    }
    let right = target.c2 > source.c2;
    let count = if right {
        target.c2.saturating_sub(source.c2) as usize
    } else {
        source.c1.saturating_sub(target.c1) as usize
    };
    if count == 0 {
        return drafts;
    }
    for r in source.r1..=source.r2 {
        let mut values: Vec<Option<Cell>> =
            (source.c1..=source.c2).map(|c| get_cell(r, c)).collect();
        if !right {
            values.reverse();
        }
        let generated = extrapolate(&values, count, 0, if right { 1 } else { -1 });
        for (i, cell) in generated.into_iter().enumerate() {
            let c = if right {
                source.c2 + 1 + i as u32
            } else {
                source.c1 - 1 - i as u32
            };
            drafts.push(FillDraft { r, c, cell });
        }
    }
    drafts
}

/// 复制单元格用于 Ctrl+D / Ctrl+R 填充：公式相对平移，字面值原样复制。
pub fn copy_cell_for_fill(cell: Option<&Cell>, dr: i64, dc: i64) -> Option<Cell> {
    let cell = cell?;
    if let Some(formula) = &cell.f {
        return Some(Cell {
            v: None,
            f: Some(translate_formula(formula, dr, dc)),
            s: cell.s,
        });
    }
    Some(Cell {
        v: cell.v.clone(),
        f: None,
        s: cell.s,
    })
}

/// 拖拽目标区域：根据指针单元格与源区域计算延伸方向。
pub fn fill_target(source: Range, r: u32, c: u32) -> Option<Range> {
    let down = r.saturating_sub(source.r2) as u64;
    let up = source.r1.saturating_sub(r) as u64;
    let right = c.saturating_sub(source.c2) as u64;
    let left = source.c1.saturating_sub(c) as u64;
    let vertical = down + up;
    let horizontal = right + left;
    if vertical == 0 && horizontal == 0 {
        return None;
    }
    if vertical >= horizontal {
        if down > 0 {
            return Some(Range::new(source.r2 + 1, source.c1, r, source.c2));
        }
        return Some(Range::new(r, source.c1, source.r1 - 1, source.c2));
    }
    if right > 0 {
        return Some(Range::new(source.r1, source.c2 + 1, source.r2, c));
    }
    Some(Range::new(source.r1, c, source.r2, source.c1 - 1))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn literal(value: CellValue) -> Option<Cell> {
        Some(Cell::literal(value))
    }

    #[test]
    fn translates_relative_references_only() {
        assert_eq!(
            translate_formula("A1+B$2+$C3+$D$4", 1, 0),
            "A2+B$2+$C4+$D$4"
        );
        assert_eq!(translate_formula("SUM(A1:A3)", 0, 1), "SUM(B1:B3)");
    }

    #[test]
    fn skips_strings_and_function_names() {
        assert_eq!(translate_formula("\"A1\"&A1", 1, 0), "\"A1\"&A2");
        assert_eq!(translate_formula("LOG10(A1)", 1, 0), "LOG10(A2)");
        assert_eq!(
            translate_formula("\"a\"\"A1\"\"\"&A1", 1, 0),
            "\"a\"\"A1\"\"\"&A2"
        );
    }

    #[test]
    fn out_of_bounds_becomes_ref_error() {
        assert_eq!(translate_formula("A1", -1, 0), "#REF!");
        assert_eq!(translate_formula("B2", 0, -2), "#REF!");
        assert_eq!(translate_formula("XFD1", 0, 1), "#REF!");
    }

    #[test]
    fn numeric_series() {
        let source = vec![
            literal(CellValue::Number(2.0)),
            literal(CellValue::Number(4.0)),
        ];
        let result = extrapolate(&source, 3, 1, 0);
        let values: Vec<f64> = result
            .iter()
            .map(|cell| {
                cell.as_ref()
                    .unwrap()
                    .v
                    .as_ref()
                    .unwrap()
                    .as_number()
                    .unwrap()
            })
            .collect();
        assert_eq!(values, vec![6.0, 8.0, 10.0]);
    }

    #[test]
    fn single_number_steps_by_one() {
        let source = vec![literal(CellValue::Number(10.0))];
        let result = extrapolate(&source, 2, 1, 0);
        assert_eq!(result[0].as_ref().unwrap().v, Some(CellValue::Number(11.0)));
        assert_eq!(result[1].as_ref().unwrap().v, Some(CellValue::Number(12.0)));
    }

    #[test]
    fn text_number_series_is_padded() {
        let source = vec![
            literal(CellValue::Text("Item 01".into())),
            literal(CellValue::Text("Item 02".into())),
        ];
        let result = extrapolate(&source, 2, 1, 0);
        let values: Vec<String> = result
            .iter()
            .map(|cell| {
                cell.as_ref()
                    .unwrap()
                    .v
                    .as_ref()
                    .unwrap()
                    .as_text()
                    .unwrap()
                    .to_owned()
            })
            .collect();
        assert_eq!(values, vec!["Item 03", "Item 04"]);
    }

    #[test]
    fn formula_series_shifts_per_cycle() {
        let source = vec![Some(Cell::formula("A1*2"))];
        let result = extrapolate(&source, 2, 1, 0);
        assert_eq!(result[0].as_ref().unwrap().f.as_deref(), Some("A2*2"));
        assert_eq!(result[1].as_ref().unwrap().f.as_deref(), Some("A3*2"));
    }

    #[test]
    fn fill_down_and_up() {
        let get = |r: u32, c: u32| match (r, c) {
            (0, 0) => literal(CellValue::Number(1.0)),
            (1, 0) => literal(CellValue::Number(3.0)),
            _ => None,
        };
        let drafts = compute_fill(Range::new(0, 0, 1, 0), Range::new(2, 0, 3, 0), get);
        let values: Vec<Option<CellValue>> = drafts
            .iter()
            .map(|draft| draft.cell.as_ref().and_then(|cell| cell.v.clone()))
            .collect();
        assert_eq!(
            values,
            vec![Some(CellValue::Number(5.0)), Some(CellValue::Number(7.0))]
        );

        let up = compute_fill(Range::new(2, 0, 3, 0), Range::new(0, 0, 1, 0), |r, _| {
            literal(CellValue::Number(if r == 2 { 10.0 } else { 12.0 }))
        });
        let values: Vec<Option<CellValue>> = up
            .iter()
            .map(|draft| draft.cell.as_ref().and_then(|cell| cell.v.clone()))
            .collect();
        assert_eq!(
            values,
            vec![Some(CellValue::Number(8.0)), Some(CellValue::Number(6.0))]
        );
    }

    #[test]
    fn fill_target_directions() {
        let source = Range::new(2, 2, 4, 3);
        assert_eq!(fill_target(source, 6, 2), Some(Range::new(5, 2, 6, 3)));
        assert_eq!(fill_target(source, 1, 2), Some(Range::new(1, 2, 1, 3)));
        assert_eq!(fill_target(source, 2, 6), Some(Range::new(2, 4, 4, 6)));
        assert_eq!(fill_target(source, 3, 3), None);
    }
}
