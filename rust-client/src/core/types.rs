//! 单元格、选区、区间与样式等核心类型。

use serde::{Deserialize, Serialize};

pub const MAX_ROWS: u32 = 1_048_576;
pub const MAX_COLS: u32 = 16_384;
pub const DEFAULT_COL_WIDTH: f32 = 104.0;
pub const DEFAULT_ROW_HEIGHT: f32 = 26.0;
pub const HEADER_WIDTH: f32 = 52.0;
pub const HEADER_HEIGHT: f32 = 30.0;
pub const MIN_COL_WIDTH: f32 = 24.0;
pub const MIN_ROW_HEIGHT: f32 = 18.0;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum CellValue {
    Number(f64),
    Text(String),
    Bool(bool),
}

impl CellValue {
    pub fn as_number(&self) -> Option<f64> {
        match self {
            CellValue::Number(n) => Some(*n),
            _ => None,
        }
    }

    pub fn as_text(&self) -> Option<&str> {
        match self {
            CellValue::Text(text) => Some(text),
            _ => None,
        }
    }
}

/// 单元格：字面值、公式（不带前导 `=`）、样式 id。
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Cell {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v: Option<CellValue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub f: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub s: Option<u32>,
}

impl Cell {
    pub fn is_empty(&self) -> bool {
        self.v.is_none() && self.f.is_none() && self.s.is_none()
    }

    pub fn literal(value: impl Into<CellValue>) -> Self {
        Self {
            v: Some(value.into()),
            ..Default::default()
        }
    }

    pub fn formula(formula: impl Into<String>) -> Self {
        Self {
            f: Some(formula.into()),
            ..Default::default()
        }
    }
}

impl From<f64> for CellValue {
    fn from(value: f64) -> Self {
        CellValue::Number(value)
    }
}

impl From<i32> for CellValue {
    fn from(value: i32) -> Self {
        CellValue::Number(value as f64)
    }
}

impl From<bool> for CellValue {
    fn from(value: bool) -> Self {
        CellValue::Bool(value)
    }
}

impl From<String> for CellValue {
    fn from(value: String) -> Self {
        CellValue::Text(value)
    }
}

impl From<&str> for CellValue {
    fn from(value: &str) -> Self {
        CellValue::Text(value.to_owned())
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Pos {
    pub r: u32,
    pub c: u32,
}

impl Pos {
    pub const fn new(r: u32, c: u32) -> Self {
        Self { r, c }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Range {
    pub r1: u32,
    pub c1: u32,
    pub r2: u32,
    pub c2: u32,
}

impl Range {
    pub const fn new(r1: u32, c1: u32, r2: u32, c2: u32) -> Self {
        Self { r1, c1, r2, c2 }
    }

    pub fn single(r: u32, c: u32) -> Self {
        Self {
            r1: r,
            c1: c,
            r2: r,
            c2: c,
        }
    }

    pub fn normalized(r1: u32, c1: u32, r2: u32, c2: u32) -> Self {
        Self {
            r1: r1.min(r2),
            c1: c1.min(c2),
            r2: r1.max(r2),
            c2: c1.max(c2),
        }
    }

    pub fn is_single(self) -> bool {
        self.r1 == self.r2 && self.c1 == self.c2
    }

    pub fn contains(self, r: u32, c: u32) -> bool {
        r >= self.r1 && r <= self.r2 && c >= self.c1 && c <= self.c2
    }

    pub fn contains_pos(self, pos: Pos) -> bool {
        self.contains(pos.r, pos.c)
    }

    pub fn intersects(self, other: Range) -> bool {
        !(self.r2 < other.r1 || self.r1 > other.r2 || self.c2 < other.c1 || self.c1 > other.c2)
    }

    pub fn cell_count(self) -> u64 {
        (self.r2 as u64 - self.r1 as u64 + 1) * (self.c2 as u64 - self.c1 as u64 + 1)
    }

    pub fn label(self) -> String {
        range_label(self)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Selection {
    pub ranges: Vec<Range>,
    pub active: Pos,
    pub anchor: Pos,
}

impl Default for Selection {
    fn default() -> Self {
        Self {
            ranges: vec![Range::single(0, 0)],
            active: Pos::default(),
            anchor: Pos::default(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkSide {
    #[serde(rename = "sheetId")]
    pub sheet_id: String,
    pub col: u32,
    pub r1: u32,
    pub r2: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SheetLink {
    pub id: String,
    pub a: LinkSide,
    pub b: LinkSide,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HAlign {
    #[default]
    Left,
    Center,
    Right,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VAlign {
    Top,
    #[default]
    Middle,
    Bottom,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BorderStyle {
    #[default]
    None,
    Thin,
    Medium,
    Thick,
    Dashed,
    Dotted,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct BorderSide {
    pub style: BorderStyle,
    pub color: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Borders {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub top: Option<BorderSide>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub right: Option<BorderSide>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bottom: Option<BorderSide>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left: Option<BorderSide>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NumberFormatId {
    #[default]
    General,
    Number,
    Integer,
    Currency,
    Percent,
    Date,
    Datetime,
    Time,
    Scientific,
    Text,
}

/// 单元格样式。所有字段都是可选的，未设置表示继承默认值。
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellStyle {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bold: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub italic: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub underline: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strike: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_family: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bg: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h_align: Option<HAlign>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v_align: Option<VAlign>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wrap: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub borders: Option<Borders>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub num_fmt: Option<NumberFormatId>,
}

/// 样式补丁：只覆盖 Some 字段。
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash)]
pub struct StylePatch {
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<bool>,
    pub strike: Option<bool>,
    pub font_size: Option<u32>,
    pub font_family: Option<String>,
    pub color: Option<String>,
    pub bg: Option<String>,
    pub h_align: Option<HAlign>,
    pub v_align: Option<VAlign>,
    pub wrap: Option<bool>,
    pub borders: Option<Borders>,
    pub num_fmt: Option<NumberFormatId>,
}

impl CellStyle {
    pub fn apply(&mut self, patch: &StylePatch) {
        if let Some(v) = patch.bold {
            self.bold = Some(v);
        }
        if let Some(v) = patch.italic {
            self.italic = Some(v);
        }
        if let Some(v) = patch.underline {
            self.underline = Some(v);
        }
        if let Some(v) = patch.strike {
            self.strike = Some(v);
        }
        if let Some(v) = patch.font_size {
            self.font_size = Some(v);
        }
        if let Some(v) = &patch.font_family {
            self.font_family = (!v.is_empty()).then(|| v.clone());
        }
        if let Some(v) = &patch.color {
            self.color = (!v.is_empty()).then(|| v.clone());
        }
        if let Some(v) = &patch.bg {
            self.bg = (!v.is_empty()).then(|| v.clone());
        }
        if let Some(v) = patch.h_align {
            self.h_align = Some(v);
        }
        if let Some(v) = patch.v_align {
            self.v_align = Some(v);
        }
        if let Some(v) = patch.wrap {
            self.wrap = Some(v);
        }
        if let Some(v) = &patch.borders {
            self.borders = Some(v.clone());
        }
        if let Some(v) = patch.num_fmt {
            self.num_fmt = Some(v);
        }
    }

    pub fn is_empty(&self) -> bool {
        *self == CellStyle::default()
    }

    pub fn bold(&self) -> bool {
        self.bold.unwrap_or(false)
    }

    pub fn italic(&self) -> bool {
        self.italic.unwrap_or(false)
    }

    pub fn underline(&self) -> bool {
        self.underline.unwrap_or(false)
    }

    pub fn strike(&self) -> bool {
        self.strike.unwrap_or(false)
    }

    pub fn font_size(&self) -> u32 {
        self.font_size.unwrap_or(13)
    }

    pub fn wrap(&self) -> bool {
        self.wrap.unwrap_or(false)
    }
}

pub fn merge_style(base: Option<&CellStyle>, patch: &StylePatch) -> CellStyle {
    let mut next = base.cloned().unwrap_or_default();
    next.apply(patch);
    next
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct UsedBounds {
    pub rows: u32,
    pub cols: u32,
    pub max_row: u32,
    pub max_col: u32,
}

pub fn norm_range(range: Range) -> Range {
    Range::normalized(range.r1, range.c1, range.r2, range.c2)
}

pub fn key(r: u32, c: u32) -> u64 {
    r as u64 * MAX_COLS as u64 + c as u64
}

pub fn key_row(k: u64) -> u32 {
    (k / MAX_COLS as u64) as u32
}

pub fn key_col(k: u64) -> u32 {
    (k % MAX_COLS as u64) as u32
}

pub fn clamp<T: PartialOrd>(value: T, min: T, max: T) -> T {
    if value < min {
        min
    } else if value > max {
        max
    } else {
        value
    }
}

pub fn col_label(c: u32) -> String {
    let mut out = String::new();
    let mut n = c as u64 + 1;
    while n > 0 {
        let m = ((n - 1) % 26) as u8;
        out.insert(0, (b'A' + m) as char);
        n = (n - 1) / 26;
    }
    out
}

pub fn cell_label(r: u32, c: u32) -> String {
    format!("{}{}", col_label(c), r + 1)
}

pub fn parse_cell_label(label: &str) -> Option<Pos> {
    let text = label.trim().trim_start_matches('$');
    let mut split = 0;
    for (i, ch) in text.char_indices() {
        if ch.is_ascii_alphabetic() || ch == '$' {
            split = i + ch.len_utf8();
        } else {
            break;
        }
    }
    if split == 0 || split >= text.len() {
        return None;
    }
    let col_text = text[..split].replace('$', "").to_ascii_uppercase();
    if col_text.is_empty() || col_text.len() > 3 {
        return None;
    }
    let row_text = text[split..].trim_start_matches('$');
    if row_text.is_empty() || row_text.len() > 7 {
        return None;
    }
    let mut col: u32 = 0;
    for ch in col_text.bytes() {
        if !ch.is_ascii_uppercase() {
            return None;
        }
        col = col * 26 + (ch - b'A' + 1) as u32;
    }
    let col = col.checked_sub(1)?;
    let row: u32 = row_text.parse().ok()?;
    if row == 0 {
        return None;
    }
    let r = row - 1;
    if r >= MAX_ROWS || col >= MAX_COLS {
        return None;
    }
    Some(Pos::new(r, col))
}

pub fn range_label(range: Range) -> String {
    if range.is_single() {
        cell_label(range.r1, range.c1)
    } else {
        format!(
            "{}:{}",
            cell_label(range.r1, range.c1),
            cell_label(range.r2, range.c2)
        )
    }
}

pub fn parse_range_label(text: &str) -> Option<Range> {
    if let Some((a, b)) = text.split_once(':') {
        let a = parse_cell_label(a)?;
        let b = parse_cell_label(b)?;
        Some(Range::normalized(a.r, a.c, b.r, b.c))
    } else {
        let p = parse_cell_label(text)?;
        Some(Range::single(p.r, p.c))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn column_labels() {
        assert_eq!(col_label(0), "A");
        assert_eq!(col_label(25), "Z");
        assert_eq!(col_label(26), "AA");
        assert_eq!(col_label(MAX_COLS - 1), "XFD");
        assert_eq!(cell_label(0, 0), "A1");
        assert_eq!(cell_label(9, 27), "AB10");
    }

    #[test]
    fn parse_labels() {
        assert_eq!(parse_cell_label("A1"), Some(Pos::new(0, 0)));
        assert_eq!(parse_cell_label("$AB$10"), Some(Pos::new(9, 27)));
        assert_eq!(
            parse_cell_label("XFD1048576"),
            Some(Pos::new(MAX_ROWS - 1, MAX_COLS - 1))
        );
        assert_eq!(parse_cell_label("XFE1"), None);
        assert_eq!(parse_cell_label("A0"), None);
        assert_eq!(parse_range_label("A1:B3"), Some(Range::new(0, 0, 2, 1)));
    }

    #[test]
    fn range_helpers() {
        let r = Range::normalized(3, 4, 1, 2);
        assert_eq!(r, Range::new(1, 2, 3, 4));
        assert!(r.contains(1, 2));
        assert!(r.contains(3, 4));
        assert!(!r.contains(0, 2));
        assert_eq!(r.label(), "C2:E4");
    }
}
