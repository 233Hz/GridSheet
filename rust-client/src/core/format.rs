//! 输入解析、Excel 日期序列与显示格式化。

use chrono::{Datelike, Duration, NaiveDate, NaiveDateTime, NaiveTime, Timelike};

use crate::core::types::{Cell, CellStyle, CellValue, HAlign, NumberFormatId, StylePatch};

pub const EXCEL_EPOCH_YEAR: i32 = 1899;
pub const DAY_MS: f64 = 86_400_000.0;

fn epoch() -> NaiveDate {
    NaiveDate::from_ymd_opt(1899, 12, 30).expect("valid epoch")
}

pub fn date_to_serial(date: NaiveDateTime) -> f64 {
    let epoch = epoch().and_time(NaiveTime::MIN);
    date.signed_duration_since(epoch).num_milliseconds() as f64 / DAY_MS
}

pub fn serial_to_datetime(serial: f64) -> Option<NaiveDateTime> {
    if !serial.is_finite() {
        return None;
    }
    let ms = (serial * DAY_MS).round() as i64;
    epoch()
        .and_time(NaiveTime::MIN)
        .checked_add_signed(Duration::milliseconds(ms))
}

pub fn format_general(value: f64) -> String {
    if !value.is_finite() {
        return if value > 0.0 {
            "∞".to_owned()
        } else if value < 0.0 {
            "-∞".to_owned()
        } else {
            "#NUM!".to_owned()
        };
    }
    if value == 0.0 {
        return "0".to_owned();
    }
    let abs = value.abs();
    if abs >= 1e11 || (abs < 1e-9 && abs > 0.0) {
        return trim_exponential(format!("{value:.5e}"));
    }
    let rounded = (value * 1e10).round() / 1e10;
    format!("{rounded}")
}

fn trim_exponential(text: String) -> String {
    let Some((mantissa, exponent)) = text.split_once('e') else {
        return text;
    };
    let mantissa = mantissa.trim_end_matches('0').trim_end_matches('.');
    format!("{mantissa}e{exponent}")
}

fn grouped(value: f64, decimals: usize) -> String {
    if !value.is_finite() {
        return format_general(value);
    }
    let negative = value < 0.0;
    let text = format!("{:.*}", decimals, value.abs());
    let (int_part, frac_part) = match text.split_once('.') {
        Some((a, b)) => (a.to_owned(), Some(b.to_owned())),
        None => (text, None),
    };
    let mut out = String::new();
    for (i, ch) in int_part.chars().rev().enumerate() {
        if i > 0 && i % 3 == 0 {
            out.insert(0, ',');
        }
        out.insert(0, ch);
    }
    if let Some(frac) = frac_part {
        out.push('.');
        out.push_str(&frac);
    }
    if negative && out != "0" {
        out.insert(0, '-');
    }
    out
}

pub fn format_number(value: f64, fmt: Option<NumberFormatId>) -> String {
    match fmt.unwrap_or(NumberFormatId::General) {
        NumberFormatId::General => format_general(value),
        NumberFormatId::Number => grouped(value, 2),
        NumberFormatId::Integer => grouped(value, 0),
        NumberFormatId::Currency => format!("¥{}", grouped(value, 2)),
        NumberFormatId::Percent => format!("{}%", grouped(value * 100.0, 2)),
        NumberFormatId::Scientific => trim_exponential(format!("{value:.6e}")),
        NumberFormatId::Date => format_date(value, false),
        NumberFormatId::Datetime => format_date(value, true),
        NumberFormatId::Time => format_time(value),
        NumberFormatId::Text => format!("{value}"),
    }
}

fn format_date(serial: f64, with_time: bool) -> String {
    let Some(dt) = serial_to_datetime(serial) else {
        return format_general(serial);
    };
    let mut out = format!("{}/{}/{}", dt.year(), dt.month() as u32, dt.day());
    if with_time {
        out.push_str(&format!(" {}:{:02}", dt.hour(), dt.minute()));
    }
    out
}

fn format_time(serial: f64) -> String {
    let frac = if serial < 0.0 { 0.0 } else { serial.fract() };
    let total = (frac * 86_400.0).round() as i64;
    let total = total.rem_euclid(86_400);
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    format!("{h:02}:{m:02}:{s:02}")
}

pub fn is_date_text(text: &str) -> bool {
    parse_date_text(text).is_some()
}

pub fn is_time_text(text: &str) -> bool {
    parse_time_text(text).is_some()
}

/// 解析 `YYYY-MM-DD` / `YYYY/M/D` / `YYYY.M.D`，可选 ` HH:MM[:SS]`。
pub fn parse_date_text(text: &str) -> Option<(f64, bool)> {
    let text = text.trim().replace('T', " ");
    let mut parts = text.split_whitespace();
    let date_part = parts.next()?;
    let time_part = parts.next();
    if parts.next().is_some() {
        return None;
    }
    let sep = if date_part.contains('-') {
        '-'
    } else if date_part.contains('/') {
        '/'
    } else if date_part.contains('.') {
        '.'
    } else {
        return None;
    };
    let nums: Vec<&str> = date_part.split(sep).collect();
    if nums.len() != 3 {
        return None;
    }
    let year: i32 = nums[0].parse().ok()?;
    let month: u32 = nums[1].parse().ok()?;
    let day: u32 = nums[2].parse().ok()?;
    let date = NaiveDate::from_ymd_opt(year, month, day)?;
    let mut with_time = false;
    let time = if let Some(time_part) = time_part {
        with_time = true;
        parse_time_value(time_part)?
    } else {
        NaiveTime::MIN
    };
    let serial = date_to_serial(date.and_time(time));
    Some(((serial * 86_400.0).round() / 86_400.0, with_time))
}

fn parse_time_value(text: &str) -> Option<NaiveTime> {
    let nums: Vec<&str> = text.split(':').collect();
    if nums.len() < 2 || nums.len() > 3 {
        return None;
    }
    let h: u32 = nums[0].parse().ok()?;
    let m: u32 = nums[1].parse().ok()?;
    let s: u32 = if nums.len() == 3 {
        nums[2].parse().ok()?
    } else {
        0
    };
    NaiveTime::from_hms_opt(h, m, s)
}

fn parse_time_text(text: &str) -> Option<f64> {
    let time = parse_time_value(text.trim())?;
    Some(
        (time.hour() as f64 * 3600.0 + time.minute() as f64 * 60.0 + time.second() as f64)
            / 86_400.0,
    )
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ParsedInput {
    pub cell: Option<Cell>,
    pub style: Option<StylePatch>,
}

fn style_num_fmt(fmt: NumberFormatId) -> StylePatch {
    StylePatch {
        num_fmt: Some(fmt),
        ..Default::default()
    }
}

/// 把编辑器输入解析为单元格。支持公式、数字、千分位、百分比、货币、日期、时间、布尔。
pub fn parse_input(text: &str) -> ParsedInput {
    if text.is_empty() {
        return ParsedInput::default();
    }
    if let Some(formula) = text.strip_prefix('=') {
        if formula.is_empty() {
            return ParsedInput {
                cell: Some(Cell::literal("=")),
                style: None,
            };
        }
        return ParsedInput {
            cell: Some(Cell::formula(formula)),
            style: None,
        };
    }
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return ParsedInput {
            cell: Some(Cell::literal(text)),
            style: None,
        };
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower == "true" {
        return ParsedInput {
            cell: Some(Cell::literal(true)),
            style: None,
        };
    }
    if lower == "false" {
        return ParsedInput {
            cell: Some(Cell::literal(false)),
            style: None,
        };
    }

    let currency_prefix = trimmed
        .chars()
        .next()
        .is_some_and(|ch| matches!(ch, '¥' | '$' | '€' | '£'));
    if currency_prefix {
        let number_text: String = trimmed
            .chars()
            .filter(|ch| !matches!(ch, '¥' | '$' | '€' | '£' | ',' | ' '))
            .collect();
        if let Ok(value) = number_text.parse::<f64>() {
            return ParsedInput {
                cell: Some(Cell::literal(value)),
                style: Some(style_num_fmt(NumberFormatId::Currency)),
            };
        }
    }
    if let Some(number_text) = trimmed.strip_suffix('%') {
        let number_text: String = number_text
            .chars()
            .filter(|ch| *ch != ',' && !ch.is_whitespace())
            .collect();
        if let Ok(value) = number_text.parse::<f64>() {
            return ParsedInput {
                cell: Some(Cell::literal(value / 100.0)),
                style: Some(style_num_fmt(NumberFormatId::Percent)),
            };
        }
    }
    let plain_number: String = trimmed.chars().filter(|ch| *ch != ',').collect();
    if let Ok(value) = plain_number.parse::<f64>() {
        if value.is_finite() {
            return ParsedInput {
                cell: Some(Cell::literal(value)),
                style: None,
            };
        }
    }
    if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        if let Ok(value) = i64::from_str_radix(hex, 16) {
            return ParsedInput {
                cell: Some(Cell::literal(value as f64)),
                style: None,
            };
        }
    }
    if let Some((serial, with_time)) = parse_date_text(trimmed) {
        return ParsedInput {
            cell: Some(Cell::literal(serial)),
            style: Some(style_num_fmt(if with_time {
                NumberFormatId::Datetime
            } else {
                NumberFormatId::Date
            })),
        };
    }
    if let Some(serial) = parse_time_text(trimmed) {
        return ParsedInput {
            cell: Some(Cell::literal(serial)),
            style: Some(style_num_fmt(NumberFormatId::Time)),
        };
    }
    ParsedInput {
        cell: Some(Cell::literal(text)),
        style: None,
    }
}

pub fn cell_input(cell: Option<&Cell>) -> String {
    let Some(cell) = cell else {
        return String::new();
    };
    if let Some(formula) = &cell.f {
        return format!("={formula}");
    }
    match &cell.v {
        None => String::new(),
        Some(CellValue::Text(text)) => text.clone(),
        Some(CellValue::Number(n)) => format_general(*n),
        Some(CellValue::Bool(b)) => b.to_string(),
    }
}

pub fn default_h_align(cell: Option<&Cell>, is_number: bool) -> HAlign {
    let Some(cell) = cell else {
        return HAlign::Left;
    };
    if cell.f.is_some() {
        return if is_number {
            HAlign::Right
        } else {
            HAlign::Left
        };
    }
    match &cell.v {
        Some(CellValue::Number(_)) => HAlign::Right,
        Some(CellValue::Bool(_)) => HAlign::Center,
        _ => HAlign::Left,
    }
}

pub fn map_excel_number_format(format: Option<&str>) -> Option<NumberFormatId> {
    let format = format?;
    let mut cleaned = String::new();
    let mut skip = false;
    for ch in format.chars() {
        match ch {
            '[' => skip = true,
            ']' => skip = false,
            _ if !skip => cleaned.push(ch),
            _ => {}
        }
    }
    let f = cleaned.trim().to_ascii_lowercase();
    if f.is_empty() {
        return None;
    }
    let has_date = f.chars().any(|ch| matches!(ch, 'y' | 'm' | 'd'));
    if has_date || f.contains("h:m") {
        if has_date && f.contains('h') {
            return Some(NumberFormatId::Datetime);
        }
        if has_date {
            return Some(NumberFormatId::Date);
        }
        if f.contains('h') {
            return Some(NumberFormatId::Time);
        }
    }
    if f.contains('%') {
        return Some(NumberFormatId::Percent);
    }
    if f.chars().any(|ch| matches!(ch, '¥' | '$' | '€' | '£')) {
        return Some(NumberFormatId::Currency);
    }
    if f.contains("e+") || f.contains("e-") {
        return Some(NumberFormatId::Scientific);
    }
    if f.contains("0.00") {
        return Some(NumberFormatId::Number);
    }
    if f.contains("#,##0") {
        return Some(NumberFormatId::Integer);
    }
    None
}

/// 只用于测试 / 日期工具。
pub fn date_parts(serial: f64) -> Option<(i32, u32, u32)> {
    let dt = serial_to_datetime(serial)?;
    Some((dt.year(), dt.month(), dt.day()))
}

pub fn style_of_serial(serial: f64) -> CellStyle {
    CellStyle {
        num_fmt: Some(if serial.fract().abs() > 1e-9 {
            NumberFormatId::Datetime
        } else {
            NumberFormatId::Date
        }),
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_formulas_and_empty() {
        assert_eq!(
            parse_input("=SUM(A1:A3)").cell,
            Some(Cell::formula("SUM(A1:A3)"))
        );
        assert_eq!(parse_input("").cell, None);
    }

    #[test]
    fn parse_numbers() {
        assert_eq!(parse_input("42").cell, Some(Cell::literal(42.0)));
        assert_eq!(parse_input("1,234.5").cell, Some(Cell::literal(1234.5)));
        let p = parse_input("12.5%");
        assert_eq!(p.cell, Some(Cell::literal(0.125)));
        assert_eq!(
            p.style.and_then(|s| s.num_fmt),
            Some(NumberFormatId::Percent)
        );
        let p = parse_input("¥1,200");
        assert_eq!(p.cell, Some(Cell::literal(1200.0)));
        assert_eq!(
            p.style.and_then(|s| s.num_fmt),
            Some(NumberFormatId::Currency)
        );
        assert_eq!(parse_input("0x1f").cell, Some(Cell::literal(31.0)));
    }

    #[test]
    fn parse_dates() {
        let p = parse_input("2026-02-14");
        assert_eq!(p.style.and_then(|s| s.num_fmt), Some(NumberFormatId::Date));
        assert!(matches!(
            p.cell.and_then(|c| c.v),
            Some(CellValue::Number(_))
        ));
        let p = parse_input("2026/2/14 13:30");
        assert_eq!(
            p.style.and_then(|s| s.num_fmt),
            Some(NumberFormatId::Datetime)
        );
        assert_eq!(
            parse_input("09:15").style.and_then(|s| s.num_fmt),
            Some(NumberFormatId::Time)
        );
    }

    #[test]
    fn excel_serial() {
        assert_eq!(
            date_to_serial(
                NaiveDate::from_ymd_opt(2024, 1, 1)
                    .unwrap()
                    .and_time(NaiveTime::MIN)
            ),
            45292.0
        );
        assert_eq!(date_parts(45292.0), Some((2024, 1, 1)));
        assert_eq!(parse_date_text("2024-01-01").map(|x| x.0), Some(45292.0));
    }

    #[test]
    fn number_formatting() {
        assert_eq!(format_general(1234.5678), "1234.5678");
        assert_eq!(format_general(1.0 / 3.0), "0.3333333333");
        assert_eq!(format_general(0.1 + 0.2), "0.3");
        assert_eq!(
            format_number(1234.5, Some(NumberFormatId::Number)),
            "1,234.50"
        );
        assert_eq!(
            format_number(0.256, Some(NumberFormatId::Percent)),
            "25.60%"
        );
        assert_eq!(
            format_number(45292.0, Some(NumberFormatId::Date)),
            "2024/1/1"
        );
    }

    #[test]
    fn cell_inputs() {
        assert_eq!(cell_input(Some(&Cell::formula("A1+1"))), "=A1+1");
        assert_eq!(cell_input(Some(&Cell::literal(12.0))), "12");
        assert_eq!(cell_input(None), "");
    }
}
