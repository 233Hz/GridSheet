//! xlsx 导入导出：umya-spreadsheet 读取，rust_xlsxwriter 写出。
#![allow(deprecated)]

use std::collections::HashMap;
use std::path::Path;

use rust_xlsxwriter::{
    Color, Format, FormatAlign, FormatBorder, FormatUnderline, Formula, Workbook as XlsxWorkbook,
};
use umya_spreadsheet::{
    BorderStyleValues, HorizontalAlignmentValues, PaneStateValues, VerticalAlignmentValues,
};

use crate::core::model::EditorModel;
use crate::core::sheet::Sheet;
use crate::core::style::StyleRegistry;
use crate::core::types::{
    BorderSide, BorderStyle, Borders, Cell, CellStyle, CellValue, HAlign, MAX_COLS, MAX_ROWS,
    NumberFormatId, Range, VAlign, parse_range_label,
};
use crate::core::workbook::Workbook;

/// 读取 xlsx，并把第三方解析器中的 panic 转成普通错误，避免导入时闪退。
pub fn read_xlsx_guarded(path: &Path) -> anyhow::Result<Workbook> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| read_xlsx(path))) {
        Ok(result) => result,
        Err(payload) => {
            let message = payload
                .downcast_ref::<String>()
                .cloned()
                .or_else(|| {
                    payload
                        .downcast_ref::<&str>()
                        .map(|text| (*text).to_owned())
                })
                .unwrap_or_else(|| "未知解析错误".to_owned());
            anyhow::bail!("xlsx 解析器异常：{message}")
        }
    }
}

pub fn read_xlsx(path: &Path) -> anyhow::Result<Workbook> {
    let mut source = umya_spreadsheet::reader::xlsx::read(path)?;
    let mut styles = StyleRegistry::default();
    let mut sheets = Vec::new();
    let mut total_cells = 0usize;

    for (index, worksheet) in source.get_sheet_collection_mut().iter_mut().enumerate() {
        let name = worksheet.get_name().to_owned();
        let mut sheet = Sheet::new(format!("s{}", index + 1), name);

        for cell in worksheet.get_cells() {
            total_cells += 1;
            if total_cells > 8_000_000 {
                anyhow::bail!(
                    "工作簿单元格超过 800 万，已中止导入以避免内存耗尽；请拆分文件后重试"
                );
            }
            let coordinate = cell.get_coordinate();
            let Some(r) = coordinate.get_row_num().checked_sub(1) else {
                continue;
            };
            let Some(c) = coordinate.get_col_num().checked_sub(1) else {
                continue;
            };
            if r >= MAX_ROWS || c >= MAX_COLS {
                continue;
            }
            let mut out = Cell::default();
            let formula = cell.get_formula();
            if !formula.is_empty() {
                out.f = Some(formula.trim_start_matches('=').to_owned());
            } else {
                let data_type = cell.get_data_type();
                match data_type {
                    "n" => {
                        if let Some(number) = cell.get_value_number() {
                            out.v = Some(CellValue::Number(number));
                        }
                    }
                    "b" => {
                        let text = cell.get_value();
                        out.v = Some(CellValue::Bool(
                            text == "1" || text.eq_ignore_ascii_case("TRUE"),
                        ));
                    }
                    "e" => {
                        out.v = Some(CellValue::Text(cell.get_value().to_string()));
                    }
                    _ => {
                        let text = cell.get_value();
                        if !text.is_empty() {
                            out.v = Some(CellValue::Text(text.to_string()));
                        }
                    }
                }
            }
            let style = cell_style_from_umya(cell.get_style());
            if !style.is_empty() {
                out.s = Some(styles.intern(style));
            }
            if !out.is_empty() {
                sheet.set_raw(r, c, Some(out));
            }
        }

        let merges: Vec<Range> = worksheet
            .get_merge_cells()
            .iter()
            .filter_map(|range| parse_range_label(&range.get_range()))
            // 防御异常文件：超大合并区会让稀疏索引展开成百万级条目。
            .filter(|range| range.cell_count() <= 1_000_000)
            .collect();
        sheet.set_merges(merges);

        for column in worksheet.get_column_dimensions() {
            let c = column.get_col_num().checked_sub(1);
            if let Some(c) = c {
                let width = column.get_width();
                if width > 0.0 {
                    sheet.col_axis.set_size(c, (width * 7.0 + 5.0) as f32);
                }
            }
        }
        for row in worksheet.get_row_dimensions() {
            let r = row.get_row_num().checked_sub(1);
            if let Some(r) = r {
                let height = row.get_height();
                if height > 0.0 {
                    sheet.row_axis.set_size(r, (height / 0.75) as f32);
                }
            }
        }

        if let Some(view) = worksheet
            .get_sheet_views_mut()
            .get_sheet_view_list_mut()
            .first_mut()
            && let Some(pane) = view.pane_mut()
            && matches!(
                pane.get_state(),
                PaneStateValues::Frozen | PaneStateValues::FrozenSplit
            )
        {
            sheet.freeze_rows = pane.get_top_left_cell().get_row_num().saturating_sub(1);
            sheet.freeze_cols = pane.get_top_left_cell().get_col_num().saturating_sub(1);
        }

        sheets.push(sheet);
    }

    if sheets.is_empty() {
        anyhow::bail!("工作簿中没有可导入的工作表");
    }
    Ok(Workbook::from_sheets(sheets, styles))
}

fn cell_style_from_umya(style: &umya_spreadsheet::Style) -> CellStyle {
    let mut out = CellStyle::default();
    if let Some(font) = style.get_font() {
        if font.get_bold() {
            out.bold = Some(true);
        }
        if font.get_italic() {
            out.italic = Some(true);
        }
        let underline = font.get_underline();
        if !underline.is_empty() && underline != "none" {
            out.underline = Some(true);
        }
        if font.get_strikethrough() {
            out.strike = Some(true);
        }
        let size = font.get_font_size().get_val();
        if size > 0.0 {
            out.font_size = Some(size.round() as u32);
        }
        let family = font.get_font_name().get_val();
        if !family.is_empty() {
            out.font_family = Some(family.to_owned());
        }
        if let Some(color) = color_from_umya(font.get_color()) {
            out.color = Some(color);
        }
    }
    if let Some(fill) = style.get_fill()
        && let Some(pattern) = fill.get_pattern_fill()
        && let Some(color) = pattern.get_foreground_color().and_then(color_from_umya)
    {
        out.bg = Some(color);
    }
    if let Some(alignment) = style.get_alignment() {
        out.h_align = match alignment.get_horizontal() {
            HorizontalAlignmentValues::Left => Some(HAlign::Left),
            HorizontalAlignmentValues::Center | HorizontalAlignmentValues::CenterContinuous => {
                Some(HAlign::Center)
            }
            HorizontalAlignmentValues::Right => Some(HAlign::Right),
            _ => None,
        };
        out.v_align = match alignment.get_vertical() {
            VerticalAlignmentValues::Top => Some(VAlign::Top),
            VerticalAlignmentValues::Center => Some(VAlign::Middle),
            VerticalAlignmentValues::Bottom => Some(VAlign::Bottom),
            _ => None,
        };
        if alignment.get_wrap_text() {
            out.wrap = Some(true);
        }
    }
    if let Some(format) = style.get_number_format() {
        let code = format.get_format_code();
        if !code.is_empty() {
            out.num_fmt = crate::core::format::map_excel_number_format(Some(code));
        }
    }
    if let Some(borders) = style.get_borders() {
        let out_borders = Borders {
            top: border_from_umya(borders.get_top()),
            right: border_from_umya(borders.get_right()),
            bottom: border_from_umya(borders.get_bottom()),
            left: border_from_umya(borders.get_left()),
        };
        if out_borders.top.is_some()
            || out_borders.right.is_some()
            || out_borders.bottom.is_some()
            || out_borders.left.is_some()
        {
            out.borders = Some(out_borders);
        }
    }
    out
}

fn border_from_umya(border: &umya_spreadsheet::Border) -> Option<BorderSide> {
    let style = border.get_style();
    if matches!(style, BorderStyleValues::None) {
        return None;
    }
    let style = match style {
        BorderStyleValues::Medium
        | BorderStyleValues::MediumDashed
        | BorderStyleValues::MediumDashDot
        | BorderStyleValues::MediumDashDotDot => BorderStyle::Medium,
        BorderStyleValues::Thick | BorderStyleValues::Double => BorderStyle::Thick,
        BorderStyleValues::Dashed | BorderStyleValues::DashDot | BorderStyleValues::DashDotDot => {
            BorderStyle::Dashed
        }
        BorderStyleValues::Dotted | BorderStyleValues::Hair => BorderStyle::Dotted,
        _ => BorderStyle::Thin,
    };
    Some(BorderSide {
        style,
        color: border
            .get_color()
            .and_then(|color| color_from_umya(&color))
            .unwrap_or_else(|| "#000000".to_owned()),
    })
}

fn color_from_umya(color: &umya_spreadsheet::Color) -> Option<String> {
    let argb = color.get_argb_str();
    if argb.len() < 6 || argb == "00000000" {
        return None;
    }
    let hex = &argb[argb.len() - 6..];
    if hex.eq_ignore_ascii_case("000000") && color.get_theme_index() == 0 && color.get_tint() == 0.0
    {
        // 主题默认黑色：交给深色主题决定，不强行写死。
        return None;
    }
    Some(format!("#{}", hex.to_uppercase()))
}

pub fn write_xlsx(model: &EditorModel, path: &Path) -> anyhow::Result<()> {
    let mut xlsx = XlsxWorkbook::new();
    xlsx.set_calculation_mode(rust_xlsxwriter::CalculationMode::Automatic);
    let mut format_cache: HashMap<u32, Format> = HashMap::new();

    for sheet in &model.workbook.sheets {
        let worksheet = xlsx.add_worksheet();
        worksheet.set_name(&sheet.name)?;
        if let Some(color) = sheet.color.as_deref().and_then(parse_hex_u32) {
            worksheet.set_tab_color(Color::RGB(color));
        }
        if sheet.freeze_rows > 0 || sheet.freeze_cols > 0 {
            let _ = worksheet.set_freeze_panes(sheet.freeze_rows, sheet.freeze_cols as u16);
        }
        for (col, width) in sheet.col_axis.overrides_in(0, u32::MAX) {
            worksheet.set_column_width(col as u16, (width - 5.0).max(1.0) / 7.0)?;
        }
        for (row, height) in sheet.row_axis.overrides_in(0, u32::MAX) {
            worksheet.set_row_height(row, height * 0.75)?;
        }

        for merge in &sheet.merges {
            let format = format_for_style(
                model
                    .workbook
                    .styles
                    .get(sheet.get(merge.r1, merge.c1).and_then(|c| c.s)),
                None,
                &mut format_cache,
            );
            worksheet.merge_range(
                merge.r1,
                merge.c1 as u16,
                merge.r2,
                merge.c2 as u16,
                "",
                &format,
            )?;
        }

        for (key, cell) in &sheet.cells {
            let r = crate::core::types::key_row(*key);
            let c = crate::core::types::key_col(*key);
            let style = model.workbook.styles.get(cell.s);
            let format = format_for_style(style, cell.s, &mut format_cache);
            if let Some(formula) = &cell.f {
                let cached = match model.computed_value(sheet, r, c, Some(cell)) {
                    Some(CellValue::Number(number)) => number.to_string(),
                    Some(CellValue::Bool(value)) => {
                        if value {
                            "TRUE".to_owned()
                        } else {
                            "FALSE".to_owned()
                        }
                    }
                    Some(CellValue::Text(text)) => text,
                    None => model.display_text(sheet, r, c),
                };
                let formula = Formula::new(format!("={formula}")).set_result(cached);
                worksheet.write_formula_with_format(r, c as u16, formula, &format)?;
            } else {
                match &cell.v {
                    Some(CellValue::Number(number)) => {
                        worksheet.write_number_with_format(r, c as u16, *number, &format)?;
                    }
                    Some(CellValue::Text(text)) => {
                        worksheet.write_string_with_format(r, c as u16, text, &format)?;
                    }
                    Some(CellValue::Bool(value)) => {
                        worksheet.write_boolean_with_format(r, c as u16, *value, &format)?;
                    }
                    None => {
                        if cell.s.is_some() {
                            worksheet.write_blank(r, c as u16, &format)?;
                        }
                    }
                }
            }
        }
    }

    xlsx.save(path)?;
    Ok(())
}

fn format_for_style(
    style: &CellStyle,
    style_id: Option<u32>,
    cache: &mut HashMap<u32, Format>,
) -> Format {
    let key = style_id.unwrap_or(0);
    if let Some(format) = cache.get(&key) {
        return format.clone();
    }
    let mut format = Format::new();
    if style.bold() {
        format = format.set_bold();
    }
    if style.italic() {
        format = format.set_italic();
    }
    if style.underline() {
        format = format.set_underline(FormatUnderline::Single);
    }
    if style.strike() {
        format = format.set_font_strikethrough();
    }
    if let Some(size) = style.font_size {
        format = format.set_font_size(size as f64);
    }
    if let Some(family) = &style.font_family {
        format = format.set_font_name(family);
    }
    if let Some(color) = style.color.as_deref().and_then(parse_hex_u32) {
        format = format.set_font_color(Color::RGB(color));
    }
    if let Some(bg) = style.bg.as_deref().and_then(parse_hex_u32) {
        format = format.set_background_color(Color::RGB(bg));
    }
    if let Some(num_fmt) = style.num_fmt.and_then(number_format_code) {
        format = format.set_num_format(num_fmt);
    }
    if let Some(align) = style.h_align {
        format = format.set_align(match align {
            HAlign::Left => FormatAlign::Left,
            HAlign::Center => FormatAlign::Center,
            HAlign::Right => FormatAlign::Right,
        });
    }
    if let Some(align) = style.v_align {
        format = format.set_align(match align {
            VAlign::Top => FormatAlign::Top,
            VAlign::Middle => FormatAlign::VerticalCenter,
            VAlign::Bottom => FormatAlign::Bottom,
        });
    }
    if style.wrap() {
        format = format.set_text_wrap();
    }
    if let Some(borders) = &style.borders {
        format = apply_border(format, borders);
    }
    cache.insert(key, format.clone());
    format
}

fn apply_border(mut format: Format, borders: &Borders) -> Format {
    let map = |side: Option<&BorderSide>| {
        side.map(|side| {
            (
                match side.style {
                    BorderStyle::Medium => FormatBorder::Medium,
                    BorderStyle::Thick => FormatBorder::Thick,
                    BorderStyle::Dashed => FormatBorder::Dashed,
                    BorderStyle::Dotted => FormatBorder::Dotted,
                    _ => FormatBorder::Thin,
                },
                parse_hex_u32(&side.color),
            )
        })
    };
    if let Some((border, color)) = map(borders.top.as_ref()) {
        format = format.set_border_top(border);
        if let Some(color) = color {
            format = format.set_border_top_color(Color::RGB(color));
        }
    }
    if let Some((border, color)) = map(borders.bottom.as_ref()) {
        format = format.set_border_bottom(border);
        if let Some(color) = color {
            format = format.set_border_bottom_color(Color::RGB(color));
        }
    }
    if let Some((border, color)) = map(borders.left.as_ref()) {
        format = format.set_border_left(border);
        if let Some(color) = color {
            format = format.set_border_left_color(Color::RGB(color));
        }
    }
    if let Some((border, color)) = map(borders.right.as_ref()) {
        format = format.set_border_right(border);
        if let Some(color) = color {
            format = format.set_border_right_color(Color::RGB(color));
        }
    }
    format
}

fn number_format_code(fmt: NumberFormatId) -> Option<&'static str> {
    match fmt {
        NumberFormatId::General => None,
        NumberFormatId::Number => Some("#,##0.00"),
        NumberFormatId::Integer => Some("#,##0"),
        NumberFormatId::Currency => Some("¥#,##0.00"),
        NumberFormatId::Percent => Some("0.00%"),
        NumberFormatId::Date => Some("yyyy/m/d"),
        NumberFormatId::Datetime => Some("yyyy/m/d h:mm"),
        NumberFormatId::Time => Some("hh:mm:ss"),
        NumberFormatId::Scientific => Some("0.000000E+00"),
        NumberFormatId::Text => Some("@"),
    }
}

fn parse_hex_u32(text: &str) -> Option<u32> {
    let text = text.trim().trim_start_matches('#');
    if text.len() != 6 {
        return None;
    }
    u32::from_str_radix(text, 16).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::sample::create_sample_workbook;

    #[test]
    fn xlsx_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.xlsx");
        let model = EditorModel::new(Some(create_sample_workbook()));
        write_xlsx(&model, &path).unwrap();
        let restored = read_xlsx(&path).unwrap();
        assert_eq!(restored.sheets[0].name, "销售报表");
        assert_eq!(restored.sheets[0].freeze_rows, 2);
        assert!(restored.sheets[0].get_merge_at(0, 0).is_some());
        assert!(restored.sheets[0].get(0, 0).is_some());
    }

    /// 手动大文件回归：`GRIDSHEET_XLSX=path cargo test --release large_xlsx -- --ignored --nocapture`
    #[test]
    #[ignore = "manual large xlsx import"]
    fn large_xlsx_import_does_not_crash() {
        let path = std::env::var("GRIDSHEET_XLSX")
            .map(std::path::PathBuf::from)
            .unwrap_or_else(|_| std::path::PathBuf::from("../tmp/large-import.xlsx"));
        if !path.exists() {
            println!("skip: {} not found", path.display());
            return;
        }
        let start = std::time::Instant::now();
        let workbook = read_xlsx_guarded(&path).expect("large xlsx should import");
        let cells: usize = workbook.sheets.iter().map(|sheet| sheet.cells.len()).sum();
        let model = EditorModel::new(Some(workbook));
        let model_start = std::time::Instant::now();
        assert!(!model.display_text(model.sheet(), 1, 0).is_empty());
        println!(
            "large import: {} sheets, {} cells, {:?}, model {:?}",
            model.workbook.sheets.len(),
            cells,
            start.elapsed(),
            model_start.elapsed()
        );
        assert!(cells > 10_000, "unexpectedly small workbook");
    }

    #[test]
    fn xlsx_multi_sheet_and_font_style_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("multi.xlsx");
        let mut workbook = Workbook::new(true);
        workbook.sheets[0].name = "第一表".to_owned();
        workbook.add_sheet(Some("第二表"), None);
        let mut model = EditorModel::new(Some(workbook));
        let first = model.workbook.sheets[0].id.clone();
        model.set_active_sheet(&first);
        model.apply_style(
            &first,
            Range::single(0, 0),
            crate::core::types::StylePatch {
                bold: Some(true),
                italic: Some(true),
                underline: Some(true),
                strike: Some(true),
                font_size: Some(18),
                font_family: Some("Arial".to_owned()),
                color: Some("#112233".to_owned()),
                bg: Some("#FFEEDD".to_owned()),
                ..Default::default()
            },
            "test",
        );
        write_xlsx(&model, &path).unwrap();
        let restored = read_xlsx(&path).unwrap();
        assert_eq!(restored.sheets.len(), 2);
        assert_eq!(restored.sheets[0].name, "第一表");
        assert_eq!(restored.sheets[1].name, "第二表");
        let cell = restored.sheets[0].get(0, 0).expect("styled cell");
        let style = restored.styles.get(cell.s);
        assert!(style.bold() && style.italic() && style.underline() && style.strike());
        assert_eq!(style.font_size, Some(18));
        assert_eq!(style.font_family.as_deref(), Some("Arial"));
        assert_eq!(style.color.as_deref(), Some("#112233"));
        assert_eq!(style.bg.as_deref(), Some("#FFEEDD"));
    }
}
