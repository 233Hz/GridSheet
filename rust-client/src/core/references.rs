//! 公式引用解析：用于编辑公式时高亮引用的单元格区域。
//!
//! 支持 `A1`、`$A$1`、`A1:B5`；跳过字符串字面量、函数名与跨表引用。

use std::collections::HashSet;

use crate::core::types::{MAX_COLS, MAX_ROWS, Pos, Range};

/// 从公式中提取当前表内的引用区域（按出现顺序去重）。
pub fn parse_formula_refs(formula: &str) -> Vec<Range> {
    let body = formula.strip_prefix('=').unwrap_or(formula);
    let mut results = Vec::new();
    let mut seen = HashSet::new();
    let mut in_string = false;
    let mut segment = String::new();
    for ch in body.chars() {
        if ch == '"' {
            if in_string {
                segment.push(ch);
                segment.clear();
                in_string = false;
            } else {
                collect_segment(&segment, &mut results, &mut seen);
                segment.clear();
                in_string = true;
            }
        } else if in_string {
            // 字符串内容直接丢弃；保留结束引号时的状态切换。
            segment.push(ch);
        } else {
            segment.push(ch);
        }
    }
    if !in_string {
        collect_segment(&segment, &mut results, &mut seen);
    }
    results
}

fn collect_segment(segment: &str, out: &mut Vec<Range>, seen: &mut HashSet<(u32, u32, u32, u32)>) {
    let chars: Vec<char> = segment.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let Some((end, start)) = parse_cell_ref(&chars, i) else {
            i += 1;
            continue;
        };
        let mut stop = end;
        let mut end_pos = start;
        if stop < chars.len()
            && chars[stop] == ':'
            && let Some((range_end, parsed_end)) = parse_cell_ref(&chars, stop + 1)
        {
            // 第二个引用必须紧跟冒号且方向合法。
            stop = range_end;
            end_pos = parsed_end;
        }
        let range = Range::normalized(start.r, start.c, end_pos.r, end_pos.c);
        let key = (range.r1, range.c1, range.r2, range.c2);
        if seen.insert(key) {
            out.push(range);
        }
        i = stop;
    }
}

fn parse_cell_ref(chars: &[char], start: usize) -> Option<(usize, Pos)> {
    let n = chars.len();
    if start > 0 {
        let prev = chars[start - 1];
        if prev.is_ascii_alphanumeric() || prev == '_' || prev == '$' || prev == '!' {
            return None;
        }
    }
    let mut j = start;
    if j < n && chars[j] == '$' {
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
    if j < n && chars[j] == '$' {
        j += 1;
    }
    let digits_start = j;
    while j < n && chars[j].is_ascii_digit() && j - digits_start < 7 {
        j += 1;
    }
    if j == digits_start {
        return None;
    }
    if j < n {
        let next = chars[j];
        if next.is_ascii_alphanumeric() || next == '_' || next == '(' {
            return None;
        }
    }
    let mut col: u32 = 0;
    for ch in &chars[letters_start..letters_end] {
        col = col * 26 + (*ch as u8 - b'A' + 1) as u32;
    }
    let col = col.checked_sub(1)?;
    let row_text: String = chars[digits_start..j].iter().collect();
    let row: u32 = row_text.parse().ok()?;
    if row == 0 || col >= MAX_COLS || row > MAX_ROWS {
        return None;
    }
    Some((j, Pos::new(row - 1, col)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_cells_and_ranges() {
        assert_eq!(
            parse_formula_refs("=SUM(A1:B2)+C3"),
            vec![Range::new(0, 0, 1, 1), Range::new(2, 2, 2, 2)]
        );
    }

    #[test]
    fn supports_absolute_refs() {
        assert_eq!(
            parse_formula_refs("=$A$1+$B2+C$3"),
            vec![
                Range::single(0, 0),
                Range::single(1, 1),
                Range::single(2, 2)
            ]
        );
    }

    #[test]
    fn skips_strings_function_names_and_cross_sheet() {
        assert_eq!(
            parse_formula_refs("=LOG10(A1)&\"B2\""),
            vec![Range::single(0, 0)]
        );
        assert!(parse_formula_refs("=Sheet1!A1+'其他表'!B2").is_empty());
    }

    #[test]
    fn dedupes_and_normalizes_ranges() {
        assert_eq!(
            parse_formula_refs("=B2:A1+A1+B2:A1"),
            vec![Range::new(0, 0, 1, 1), Range::single(0, 0)]
        );
    }
}
