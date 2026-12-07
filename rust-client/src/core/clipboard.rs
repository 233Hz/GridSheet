//! TSV / HTML 序列化与解析。

use crate::core::model::EditorModel;
use crate::core::sheet::Sheet;
use crate::core::types::{Cell, Range};

pub fn escape_tsv_field(value: &str) -> String {
    if value
        .chars()
        .any(|ch| matches!(ch, '\t' | '\n' | '\r' | '"'))
    {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_owned()
    }
}

pub fn range_to_tsv(model: &EditorModel, sheet: &Sheet, range: Range) -> String {
    let mut lines = Vec::new();
    for r in range.r1..=range.r2 {
        let mut cells = Vec::new();
        for c in range.c1..=range.c2 {
            cells.push(escape_tsv_field(&model.display_text(sheet, r, c)));
        }
        lines.push(cells.join("\t"));
    }
    lines.join("\r\n")
}

pub fn range_to_html(model: &EditorModel, sheet: &Sheet, range: Range) -> String {
    let mut rows = Vec::new();
    for r in range.r1..=range.r2 {
        let mut cells = Vec::new();
        for c in range.c1..=range.c2 {
            let cell = sheet.get(r, c);
            let style = model.workbook.styles.get(cell.and_then(|cell| cell.s));
            let text = escape_html(&model.display_text(sheet, r, c));
            let css = css_for_style(style);
            cells.push(format!(
                "<td{}>{}</td>",
                if css.is_empty() {
                    String::new()
                } else {
                    format!(" style=\"{css}\"")
                },
                if text.is_empty() {
                    "&nbsp;".to_owned()
                } else {
                    text
                }
            ));
        }
        rows.push(format!("<tr>{}</tr>", cells.join("")));
    }
    format!(
        "<table border=\"1\" style=\"border-collapse:collapse\">{}</table>",
        rows.join("")
    )
}

fn css_for_style(style: &crate::core::types::CellStyle) -> String {
    let mut parts = Vec::new();
    if style.bold() {
        parts.push("font-weight:600".to_owned());
    }
    if style.italic() {
        parts.push("font-style:italic".to_owned());
    }
    let mut deco = Vec::new();
    if style.underline() {
        deco.push("underline");
    }
    if style.strike() {
        deco.push("line-through");
    }
    if !deco.is_empty() {
        parts.push(format!("text-decoration:{}", deco.join(" ")));
    }
    if let Some(color) = &style.color {
        parts.push(format!("color:{color}"));
    }
    if let Some(bg) = &style.bg {
        parts.push(format!("background-color:{bg}"));
    }
    if let Some(align) = style.h_align {
        parts.push(format!(
            "text-align:{}",
            match align {
                crate::core::types::HAlign::Left => "left",
                crate::core::types::HAlign::Center => "center",
                crate::core::types::HAlign::Right => "right",
            }
        ));
    }
    if style.wrap() {
        parts.push("white-space:pre-wrap".to_owned());
    }
    parts.join(";")
}

pub fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub fn parse_delimited(text: &str, delimiter: char) -> Vec<Vec<String>> {
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if quoted {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    field.push('"');
                    chars.next();
                } else {
                    quoted = false;
                }
            } else {
                field.push(ch);
            }
            continue;
        }
        if ch == '"' && field.is_empty() {
            quoted = true;
        } else if ch == delimiter {
            row.push(std::mem::take(&mut field));
        } else if ch == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            row.push(std::mem::take(&mut field));
            rows.push(std::mem::take(&mut row));
        } else if ch == '\n' {
            row.push(std::mem::take(&mut field));
            rows.push(std::mem::take(&mut row));
        } else {
            field.push(ch);
        }
    }
    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    while rows
        .last()
        .is_some_and(|row| row.len() == 1 && row[0].is_empty())
    {
        rows.pop();
    }
    rows
}

pub fn capture_range(sheet: &Sheet, range: Range) -> Vec<Vec<Option<Cell>>> {
    let mut matrix = Vec::new();
    for r in range.r1..=range.r2 {
        let mut row = Vec::new();
        for c in range.c1..=range.c2 {
            row.push(sheet.get(r, c).cloned());
        }
        matrix.push(row);
    }
    matrix
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_quoted_tsv() {
        let rows = parse_delimited("a\t\"b\tc\"\r\n1\t2", '\t');
        assert_eq!(rows, vec![vec!["a", "b\tc"], vec!["1", "2"]]);
    }

    #[test]
    fn escapes_fields() {
        assert_eq!(escape_tsv_field("a\tb"), "\"a\tb\"");
        assert_eq!(escape_tsv_field("a\"b"), "\"a\"\"b\"");
    }
}
