#![allow(deprecated)]

use std::collections::HashSet;
use std::time::{Duration, Instant};

use eframe::egui::{
    self, Align, Align2, Color32, CornerRadius, FontFamily, FontId, Key, Layout, Margin, RichText,
    Stroke, TextEdit, Ui, Vec2,
};

use crate::core::benchmark::create_benchmark_workbook;
use crate::core::clipboard::{capture_range, parse_delimited, range_to_html, range_to_tsv};
use crate::core::fill::copy_cell_for_fill;
use crate::core::format::parse_input;
use crate::core::model::{ClipboardData, EditorModel};
use crate::core::sample::create_sample_workbook;
use crate::core::types::{
    Cell, CellStyle, CellValue, HAlign, LinkSide, MAX_COLS, MAX_ROWS, NumberFormatId, Pos, Range,
    Selection, StylePatch, VAlign, cell_label, clamp, merge_style, parse_range_label,
};
use crate::core::workbook::Workbook;
use crate::io::{archive, autosave, csv, xlsx};
use crate::render::grid::{GridAction, GridState};
use crate::render::theme::{GridTheme, parse_hex_color};
use crate::ui::fonts::install_fonts;

/// 超过该单元格数时暂停自动保存，避免序列化峰值内存拖垮进程。
const AUTOSAVE_CELL_LIMIT: usize = 1_000_000;

const TEXT_COLORS: &[(&str, &str)] = &[
    ("黑色", "#111111"),
    ("深灰", "#444444"),
    ("中灰", "#666666"),
    ("浅灰", "#999999"),
    ("白色", "#ffffff"),
    ("深绿", "#1b5e20"),
    ("深蓝", "#0d47a1"),
    ("深红", "#b71c1c"),
];

const FILL_COLORS: &[(&str, &str)] = &[
    ("浅灰", "#f5f5f5"),
    ("边框灰", "#e5e5e5"),
    ("中灰", "#d4d4d4"),
    ("深灰", "#999999"),
    ("白色", "#ffffff"),
    ("浅绿", "#e8f5e9"),
    ("浅蓝", "#e3f2fd"),
    ("浅黄", "#fff8e1"),
    ("浅红", "#ffebee"),
];

const NUMBER_FORMATS: &[(NumberFormatId, &str)] = &[
    (NumberFormatId::General, "常规"),
    (NumberFormatId::Number, "数值"),
    (NumberFormatId::Integer, "整数"),
    (NumberFormatId::Currency, "货币"),
    (NumberFormatId::Percent, "百分比"),
    (NumberFormatId::Date, "日期"),
    (NumberFormatId::Datetime, "日期时间"),
    (NumberFormatId::Time, "时间"),
    (NumberFormatId::Scientific, "科学计数"),
    (NumberFormatId::Text, "文本"),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum EditFocus {
    Cell,
    FormulaBar,
}

struct EditState {
    pos: Pos,
    text: String,
    request_focus: bool,
    focused: bool,
    focus: EditFocus,
}

#[derive(Clone, Debug, Default)]
struct FindState {
    open: bool,
    query: String,
    replace: String,
    case_sensitive: bool,
    whole_cell: bool,
    matches: Vec<(String, u32, u32)>,
    index: usize,
    show_all: bool,
    focus_query: bool,
}

enum PendingLoad {
    Xlsx(Vec<std::path::PathBuf>),
    Csv(Vec<std::path::PathBuf>),
    Archive(std::path::PathBuf),
    Benchmark,
}

#[derive(Clone, Debug)]
struct ImportDialogState {
    label: String,
    workbook: Workbook,
    selected: HashSet<String>,
    append: bool,
}

#[derive(Clone, Debug)]
struct CompareState {
    range_a: Range,
    range_b: Range,
    diffs: Vec<(u32, u32, String, String)>,
    total: u64,
}

#[derive(Clone, Debug)]
struct FilterValue {
    value: String,
    count: usize,
}

#[derive(Clone, Debug)]
struct FilterMenuState {
    col: u32,
    pos: egui::Pos2,
    values: Vec<FilterValue>,
    selected: HashSet<String>,
    search: String,
    truncated: bool,
}

pub struct GridSheetApp {
    model: EditorModel,
    grid: GridState,
    theme: GridTheme,
    editing: Option<EditState>,
    context_menu: Option<(Pos, egui::Pos2)>,
    toast: Option<(String, f64)>,
    last_saved_revision: u64,
    last_save_attempt: Instant,
    save_error: Option<String>,
    name_box: String,
    format_painter: Option<CellStyle>,
    edit_cursor: usize,
    pending_cursor: Option<usize>,
    functions: Vec<crate::core::formula_suggest::FormulaFunction>,
    formula_suggest: Option<crate::core::formula_suggest::FormulaSuggestionContext>,
    suggest_index: usize,
    suggest_dismissed: bool,
    find: FindState,
    filter_menu: Option<FilterMenuState>,
    rename_sheet: Option<(String, String)>,
    confirm_delete_sheet: Option<String>,
    compare: Option<CompareState>,
    import_dialog: Option<ImportDialogState>,
    drag_hover: bool,
    tab_drag: Option<usize>,
    pending_load: Option<PendingLoad>,
    loading_label: Option<String>,
    link_draft: Option<LinkSide>,
    link_history: Vec<(String, Selection)>,
}

impl GridSheetApp {
    pub fn new(cc: &eframe::CreationContext<'_>) -> Self {
        install_fonts(&cc.egui_ctx);
        let dark = cc
            .storage
            .and_then(|storage| storage.get_string("theme"))
            .is_some_and(|theme| theme == "dark");
        let theme = GridTheme::from_dark(dark);
        configure_style(&cc.egui_ctx, &theme);
        let (workbook, active_index) = autosave::load()
            .map(|(workbook, index)| (workbook, Some(index)))
            .unwrap_or_else(|| (create_sample_workbook(), None));
        let mut model = EditorModel::new(Some(workbook));
        if let Some(index) = active_index
            && let Some(sheet) = model.workbook.sheets.get(index)
        {
            let id = sheet.id.clone();
            model.set_active_sheet(&id);
        }
        let last_saved_revision = model.doc_revision;
        let name_box = cell_label(0, 0);
        Self {
            model,
            grid: GridState::default(),
            theme,
            editing: None,
            context_menu: None,
            toast: None,
            last_saved_revision,
            last_save_attempt: Instant::now(),
            save_error: None,
            name_box,
            format_painter: None,
            edit_cursor: 0,
            pending_cursor: None,
            functions: crate::core::formula_suggest::builtin_functions(),
            formula_suggest: None,
            suggest_index: 0,
            suggest_dismissed: false,
            find: FindState::default(),
            filter_menu: None,
            rename_sheet: None,
            confirm_delete_sheet: None,
            compare: None,
            import_dialog: None,
            drag_hover: false,
            tab_drag: None,
            pending_load: None,
            loading_label: None,
            link_draft: None,
            link_history: Vec::new(),
        }
    }

    fn notify(&mut self, text: impl Into<String>) {
        self.toast = Some((text.into(), 0.0));
    }

    fn replace_workbook(&mut self, workbook: Workbook, benchmark: bool) {
        self.model = EditorModel::new(Some(workbook));
        self.model.autosave_suspended = benchmark;
        self.grid = GridState::default();
        self.editing = None;
        self.context_menu = None;
        self.last_saved_revision = self.model.doc_revision.wrapping_sub(1);
        self.last_save_attempt = Instant::now();
        self.save_error = None;
        self.name_box = cell_label(0, 0);
        self.format_painter = None;
        self.edit_cursor = 0;
        self.pending_cursor = None;
        self.formula_suggest = None;
        self.suggest_index = 0;
        self.suggest_dismissed = false;
        self.find = FindState::default();
        self.filter_menu = None;
        self.rename_sheet = None;
        self.confirm_delete_sheet = None;
        self.compare = None;
        self.import_dialog = None;
        self.drag_hover = false;
        self.tab_drag = None;
        self.pending_load = None;
        self.loading_label = None;
        self.link_draft = None;
        self.link_history.clear();
    }

    fn save_now(&mut self) {
        match autosave::save(&self.model) {
            Ok(()) => {
                self.last_saved_revision = self.model.doc_revision;
                self.save_error = None;
                self.notify("已保存到本地");
            }
            Err(err) => self.report_save_error(format!("保存失败：{err}")),
        }
    }

    fn report_save_error(&mut self, message: String) {
        if self.save_error.as_deref() != Some(message.as_str()) {
            self.save_error = Some(message.clone());
            self.notify(message);
        }
    }

    fn maybe_autosave(&mut self) {
        if self.model.autosave_suspended || self.model.total_cells() > AUTOSAVE_CELL_LIMIT {
            return;
        }
        if self.model.doc_revision == self.last_saved_revision {
            return;
        }
        if self.last_save_attempt.elapsed() < Duration::from_millis(1200) {
            return;
        }
        self.last_save_attempt = Instant::now();
        match autosave::save(&self.model) {
            Ok(()) => {
                self.last_saved_revision = self.model.doc_revision;
                self.save_error = None;
            }
            Err(err) => self.report_save_error(format!("自动保存失败：{err}")),
        }
    }

    fn new_blank(&mut self) {
        self.replace_workbook(Workbook::default(), false);
        self.notify("已新建空白工作簿");
    }

    fn load_sample(&mut self) {
        self.replace_workbook(create_sample_workbook(), false);
        self.notify("已载入示例工作簿");
    }

    fn set_style(&mut self, patch: StylePatch, label: &str) {
        let sheet_id = self.model.active_sheet_id.clone();
        let range = self.model.primary_range();
        self.model.apply_style(&sheet_id, range, patch, label);
    }

    fn toggle_inline(&mut self, bold: bool, italic: bool, underline: bool, strike: bool) {
        let active = self.model.selection.active;
        let style = self
            .model
            .style_of(self.model.sheet(), active.r, active.c)
            .clone();
        let patch = StylePatch {
            bold: bold.then_some(!style.bold()),
            italic: italic.then_some(!style.italic()),
            underline: underline.then_some(!style.underline()),
            strike: strike.then_some(!style.strike()),
            ..Default::default()
        };
        let label = if bold {
            "加粗"
        } else if italic {
            "斜体"
        } else if underline {
            "下划线"
        } else {
            "删除线"
        };
        self.set_style(patch, label);
    }

    fn merge_cells(&mut self) {
        let range = self.model.primary_range();
        if range.is_single() {
            self.notify("请先框选要合并的区域");
            return;
        }
        self.model.merge_range(range);
        self.notify("已合并单元格");
    }

    fn unmerge_cells(&mut self) {
        let range = self.model.primary_range();
        self.model.unmerge_range(range);
        self.notify("已取消合并");
    }

    fn toggle_filter(&mut self) {
        if self.model.sheet().filter_range.is_some() {
            self.model.clear_filter();
            self.notify("已取消筛选");
        } else {
            let range = self.model.primary_range();
            let bounds = self.model.used_bounds_for_autofit();
            let filter = if range.is_single() {
                Range::new(0, 0, bounds.0, bounds.1)
            } else {
                range
            };
            self.model.set_filter(filter);
            self.notify("已开启筛选");
        }
    }

    fn start_edit(&mut self, pos: Pos, seed: Option<String>) {
        self.start_edit_with_focus(pos, seed, EditFocus::Cell);
    }

    fn start_edit_with_focus(&mut self, pos: Pos, seed: Option<String>, focus: EditFocus) {
        let pos = self.model.normalize_pos(pos.r, pos.c);
        let text = seed.unwrap_or_else(|| self.model.input_of(self.model.sheet(), pos.r, pos.c));
        self.grid.editing_cell = Some(pos);
        self.grid.reference_ranges = crate::core::references::parse_formula_refs(&text);
        self.edit_cursor = text.chars().count();
        self.pending_cursor = None;
        self.formula_suggest = None;
        self.suggest_dismissed = false;
        self.editing = Some(EditState {
            pos,
            text,
            request_focus: true,
            focused: false,
            focus,
        });
        self.name_box = cell_label(pos.r, pos.c);
    }

    fn commit_edit(&mut self, move_dir: Option<(i32, i32)>) {
        let Some(edit) = self.editing.take() else {
            return;
        };
        self.grid.editing_cell = None;
        self.grid.reference_ranges.clear();
        self.grid.point_range = None;
        let sheet_id = self.model.active_sheet_id.clone();
        self.model
            .set_cell_input(&sheet_id, edit.pos.r, edit.pos.c, &edit.text);
        if let Some((dr, dc)) = move_dir {
            self.move_active(dr, dc, false);
        }
    }

    fn cancel_edit(&mut self) {
        self.editing = None;
        self.grid.editing_cell = None;
        self.grid.reference_ranges.clear();
        self.grid.point_range = None;
    }

    fn move_active(&mut self, dr: i32, dc: i32, extend: bool) {
        let active = self.model.selection.active;
        let r = clamp(active.r as i64 + dr as i64, 0, MAX_ROWS as i64 - 1) as u32;
        let c = clamp(active.c as i64 + dc as i64, 0, MAX_COLS as i64 - 1) as u32;
        let (r, c) = if dc == 0 {
            let sheet = self.model.sheet_mut();
            let mut rr = r;
            if sheet.row_axis.is_hidden(rr) {
                rr = if dr > 0 {
                    sheet.row_axis.next_visible(rr)
                } else {
                    sheet.row_axis.prev_visible(rr)
                };
            }
            (rr, c)
        } else {
            (r, c)
        };
        self.model.set_selection(r, c, extend, false);
        self.name_box = cell_label(r, c);
    }

    fn jump(&mut self, dr: i32, dc: i32, extend: bool) {
        let start = self.model.selection.active;
        let start_filled = self.model.sheet().get(start.r, start.c).is_some();
        let mut r = start.r as i64;
        let mut c = start.c as i64;
        for _ in 0..20_000 {
            let nr = r + dr as i64;
            let nc = c + dc as i64;
            if nr < 0 || nc < 0 || nr >= MAX_ROWS as i64 || nc >= MAX_COLS as i64 {
                break;
            }
            let filled = self.model.sheet().get(nr as u32, nc as u32).is_some();
            if start_filled {
                if !filled {
                    break;
                }
            } else if filled {
                r = nr;
                c = nc;
                break;
            }
            r = nr;
            c = nc;
        }
        self.model.set_selection(r as u32, c as u32, extend, false);
        self.name_box = cell_label(r as u32, c as u32);
    }

    fn copy_selection(&mut self, cut: bool) {
        let sheet_id = self.model.active_sheet_id.clone();
        let range = self.model.primary_range();
        let sheet = self.model.sheet();
        let plain = range_to_tsv(&self.model, sheet, range);
        let html = range_to_html(&self.model, sheet, range);
        let matrix = capture_range(sheet, range);
        self.model.clipboard = Some(ClipboardData {
            sheet_id: sheet_id.clone(),
            range,
            matrix,
            plain: plain.clone(),
        });
        self.model.cut_range = cut.then_some((sheet_id, range));
        if let Ok(mut clipboard) = arboard::Clipboard::new() {
            let _ = clipboard.set_html(html, Some(plain));
        }
        let multi = self.model.selection.ranges.len() > 1;
        self.notify(match (cut, multi) {
            (true, true) => "已剪切主选区到剪贴板（多选区仅复制主选区）",
            (true, false) => "已剪切到剪贴板",
            (false, true) => "已复制主选区到剪贴板（多选区仅复制主选区）",
            (false, false) => "已复制到剪贴板",
        });
    }

    fn paste_from_clipboard(&mut self) {
        let text = arboard::Clipboard::new()
            .ok()
            .and_then(|mut clipboard| clipboard.get_text().ok())
            .unwrap_or_default();
        if text.is_empty() {
            return;
        }
        let internal = self
            .model
            .clipboard
            .as_ref()
            .is_some_and(|clipboard| clipboard.plain == text);
        let source: Vec<Vec<Option<Cell>>> = if internal {
            self.model
                .clipboard
                .as_ref()
                .map(|clipboard| clipboard.matrix.clone())
                .unwrap_or_default()
        } else {
            let delimiter = if text.contains('\t') { '\t' } else { ',' };
            let rows = parse_delimited(&text, delimiter);
            let mut matrix = Vec::new();
            for row in rows {
                let mut out = Vec::new();
                for field in row {
                    if field.is_empty() {
                        out.push(None);
                        continue;
                    }
                    let parsed = parse_input(&field);
                    let Some(mut cell) = parsed.cell else {
                        out.push(None);
                        continue;
                    };
                    if let Some(patch) = parsed.style {
                        let merged = merge_style(None, &patch);
                        cell.s = Some(self.model.workbook.styles.intern(merged));
                    }
                    out.push(Some(cell));
                }
                matrix.push(out);
            }
            matrix
        };
        if source.is_empty() {
            return;
        }
        let active = self.model.selection.active;
        let sheet_id = self.model.active_sheet_id.clone();
        let origin = self.model.clipboard.as_ref().and_then(|clipboard| {
            (internal && clipboard.sheet_id == sheet_id)
                .then_some((clipboard.range.r1, clipboard.range.c1))
        });
        let cut = self
            .model
            .cut_range
            .clone()
            .filter(|(cut_sheet, _)| cut_sheet == &sheet_id);
        let mut cut_cells = Vec::new();
        if let Some((_, range)) = &cut {
            self.model
                .sheet()
                .for_each_in_range(*range, |r, c, _| cut_cells.push((r, c)));
        }
        let mut drafts = Vec::new();
        let mut dest_keys = HashSet::new();
        let mut max_r = active.r;
        let mut max_c = active.c;
        for (sr, row) in source.iter().enumerate() {
            for (sc, cell) in row.iter().enumerate() {
                let r = active.r + sr as u32;
                let c = active.c + sc as u32;
                if r >= MAX_ROWS || c >= MAX_COLS {
                    continue;
                }
                max_r = max_r.max(r);
                max_c = max_c.max(c);
                dest_keys.insert(crate::core::types::key(r, c));
                let cell = match origin {
                    Some((origin_r, origin_c)) => copy_cell_for_fill(
                        cell.as_ref(),
                        active.r as i64 - origin_r as i64,
                        active.c as i64 - origin_c as i64,
                    ),
                    None => cell.clone(),
                };
                drafts.push(crate::core::model::CellDraft { r, c, cell });
            }
        }
        for (r, c) in cut_cells {
            if !dest_keys.contains(&crate::core::types::key(r, c)) {
                drafts.push(crate::core::model::CellDraft { r, c, cell: None });
            }
        }
        if drafts.is_empty() {
            return;
        }
        self.model.write_cells(
            &sheet_id,
            drafts,
            if cut.is_some() { "剪切" } else { "粘贴" },
        );
        self.model.cut_range = None;
        self.model
            .select_range(Range::new(active.r, active.c, max_r, max_c), false);
        self.notify(if cut.is_some() {
            "已剪切"
        } else {
            "已粘贴"
        });
    }

    fn clear_selection(&mut self, keep_style: bool) {
        let sheet_id = self.model.active_sheet_id.clone();
        let range = self.model.primary_range();
        self.model.clear_range(&sheet_id, range, keep_style);
    }

    fn fill_down(&mut self) {
        if !self.model.fill_down() {
            self.notify("请先选中包含源单元格的多行区域");
        }
    }

    fn fill_right(&mut self) {
        if !self.model.fill_right() {
            self.notify("请先选中包含源单元格的多列区域");
        }
    }

    fn apply_format_painter(&mut self, range: Range) {
        let Some(style) = self.format_painter.take() else {
            return;
        };
        let patch = StylePatch {
            bold: style.bold,
            italic: style.italic,
            underline: style.underline,
            strike: style.strike,
            font_size: style.font_size,
            font_family: style.font_family.clone(),
            color: style.color.clone(),
            bg: style.bg.clone(),
            h_align: style.h_align,
            v_align: style.v_align,
            wrap: style.wrap,
            borders: style.borders.clone(),
            num_fmt: style.num_fmt,
        };
        let sheet_id = self.model.active_sheet_id.clone();
        self.model.apply_style(&sheet_id, range, patch, "格式刷");
        self.notify("已应用格式");
    }

    fn toggle_format_painter(&mut self) {
        if self.format_painter.is_some() {
            self.format_painter = None;
            self.notify("已关闭格式刷");
            return;
        }
        let active = self.model.selection.active;
        let style = self
            .model
            .style_of(self.model.sheet(), active.r, active.c)
            .clone();
        self.format_painter = Some(style);
        self.notify("格式刷已启用：拖选目标单元格应用格式，Esc 取消");
    }

    fn apply_filter_menu(&mut self) {
        let Some(menu) = self.filter_menu.take() else {
            return;
        };
        let all_selected = !menu.values.is_empty() && menu.selected.len() >= menu.values.len();
        if all_selected {
            self.model.set_filter_condition(menu.col, None);
            self.notify(format!("已清除 {} 列筛选", cell_label(0, menu.col)));
        } else {
            self.model
                .set_filter_condition(menu.col, Some(menu.selected));
            self.notify(format!("已应用 {} 列筛选", cell_label(0, menu.col)));
        }
        self.ensure_active_visible();
    }

    fn ensure_active_visible(&mut self) {
        let active = self.model.selection.active;
        self.grid.reveal(&mut self.model, active.r, active.c);
    }

    fn handle_keyboard(&mut self, ctx: &egui::Context) {
        if self.editing.is_some() || ctx.egui_wants_keyboard_input() {
            if ctx.input(|i| i.key_pressed(Key::Escape)) {
                self.cancel_edit();
                self.context_menu = None;
                return;
            }
            if ctx.input(|i| i.modifiers.command && i.key_pressed(Key::F)) {
                self.commit_edit(None);
                self.open_find();
                return;
            }
            if ctx.input(|i| i.modifiers.command && i.key_pressed(Key::S)) {
                self.commit_edit(None);
                self.save_now();
                return;
            }
            return;
        }
        let modifiers = ctx.input(|i| i.modifiers);
        let active = self.model.selection.active;
        let extend = modifiers.shift;
        let command = modifiers.command;

        if ctx.input(|i| i.key_pressed(Key::Escape)) {
            self.context_menu = None;
            self.filter_menu = None;
            self.format_painter = None;
            if self.find.open {
                self.find.open = false;
                self.grid.find_cells.clear();
            }
            if self.compare.is_some() {
                self.compare = None;
                self.grid.diff_cells.clear();
            }
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::ArrowUp)) {
            if command {
                self.jump(-1, 0, extend);
            } else {
                self.move_active(-1, 0, extend);
            }
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::ArrowDown)) {
            if command {
                self.jump(1, 0, extend);
            } else {
                self.move_active(1, 0, extend);
            }
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::ArrowLeft)) {
            if modifiers.alt {
                self.navigate_link_back();
            } else if command {
                self.jump(0, -1, extend);
            } else {
                self.move_active(0, -1, extend);
            }
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::ArrowRight)) {
            if command {
                self.jump(0, 1, extend);
            } else {
                self.move_active(0, 1, extend);
            }
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::Tab)) {
            self.move_active(0, if modifiers.shift { -1 } else { 1 }, false);
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::Enter)) && !command {
            self.move_active(if modifiers.shift { -1 } else { 1 }, 0, false);
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::Home)) {
            if command {
                self.model.set_selection(0, 0, extend, false);
            } else {
                self.model.set_selection(active.r, 0, extend, false);
            }
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::End)) && command {
            let (max_row, max_col) = self.model.used_bounds_for_autofit();
            self.model.set_selection(max_row, max_col, extend, false);
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::PageDown)) {
            let rows = self.grid.last_layout.rows_scroll.len().max(1) as i32;
            self.move_active(rows.saturating_sub(1), 0, extend);
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::PageUp)) {
            let rows = self.grid.last_layout.rows_scroll.len().max(1) as i32;
            self.move_active(-(rows.saturating_sub(1)), 0, extend);
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::F2)) {
            self.start_edit(active, None);
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::Delete) || i.key_pressed(Key::Backspace)) {
            self.clear_selection(true);
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::Space)) {
            if modifiers.shift {
                self.model.select_rows(active.r, active.r);
                return;
            }
            if command {
                self.model.select_cols(active.c, active.c);
                return;
            }
        }

        if command {
            if ctx.input(|i| i.key_pressed(Key::A)) {
                self.model.select_all();
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::C)) {
                self.copy_selection(false);
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::X)) {
                self.copy_selection(true);
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::V)) {
                self.paste_from_clipboard();
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::Z)) {
                if modifiers.shift {
                    self.model.redo();
                } else {
                    self.model.undo();
                }
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::Y)) {
                self.model.redo();
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::B)) {
                self.toggle_inline(true, false, false, false);
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::I)) {
                self.toggle_inline(false, true, false, false);
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::U)) {
                self.toggle_inline(false, false, true, false);
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::S)) {
                self.save_now();
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::D)) {
                self.fill_down();
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::R)) {
                self.fill_right();
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::F)) {
                self.open_find();
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::Plus) || i.key_pressed(Key::Equals)) {
                self.grid.zoom = clamp(self.grid.zoom + 0.1, 0.5, 2.0);
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::Minus)) {
                self.grid.zoom = clamp(self.grid.zoom - 0.1, 0.5, 2.0);
                return;
            }
            if ctx.input(|i| i.key_pressed(Key::Num0)) {
                self.grid.zoom = 1.0;
                return;
            }
        }

        if !command && !modifiers.alt {
            let text: String = ctx.input(|i| {
                i.events
                    .iter()
                    .filter_map(|event| {
                        if let egui::Event::Text(text) = event {
                            Some(text.clone())
                        } else {
                            None
                        }
                    })
                    .collect()
            });
            if !text.is_empty() {
                self.start_edit(active, Some(text));
            }
        }
    }

    fn handle_grid_action(&mut self, action: GridAction) {
        match action {
            GridAction::StartEdit(pos) => self.start_edit(pos, None),
            GridAction::ContextMenu(pos, screen_pos) => {
                self.context_menu = Some((pos, screen_pos));
            }
            GridAction::AutoFill { source, target } => {
                if self.model.auto_fill(source, target) {
                    self.notify("已自动填充");
                }
            }
            GridAction::FormatPaint(range) => self.apply_format_painter(range),
            GridAction::InsertReference(range) => self.insert_reference(range),
            GridAction::CommitAndSelect(pos) => {
                self.commit_edit(None);
                self.model.set_selection(pos.r, pos.c, false, false);
                self.name_box = cell_label(pos.r, pos.c);
            }
            GridAction::FilterMenu(col, pos) => self.open_filter_menu(col, pos),
            GridAction::LinkNavigate(pos) => self.navigate_link(pos),
            GridAction::None => {}
        }
    }

    fn refresh_formula_suggestions(&mut self, caret: usize) {
        if self.suggest_dismissed {
            self.formula_suggest = None;
            return;
        }
        let Some(edit) = &self.editing else {
            self.formula_suggest = None;
            return;
        };
        self.formula_suggest = crate::core::formula_suggest::formula_suggestions(
            &self.functions,
            &edit.text,
            caret,
            8,
        );
        if let Some(context) = &self.formula_suggest {
            self.suggest_index = self
                .suggest_index
                .min(context.items.len().saturating_sub(1));
        } else {
            self.suggest_index = 0;
        }
    }

    fn apply_suggestion(&mut self) {
        let Some(context) = self.formula_suggest.clone() else {
            return;
        };
        let Some(item) = context.items.get(self.suggest_index).cloned() else {
            return;
        };
        let Some(edit) = &mut self.editing else {
            return;
        };
        let (value, caret) = crate::core::formula_suggest::apply_formula_suggestion(
            &edit.text, &context, &item.name,
        );
        edit.text = value;
        edit.request_focus = true;
        self.edit_cursor = caret;
        self.pending_cursor = Some(caret);
        self.formula_suggest = None;
        self.suggest_index = 0;
        self.suggest_dismissed = false;
        self.grid.reference_ranges = crate::core::references::parse_formula_refs(&edit.text);
    }

    fn show_formula_suggest(&mut self, ui: &Ui, anchor: egui::Rect) {
        let Some(context) = self.formula_suggest.clone() else {
            return;
        };
        if context.items.is_empty() {
            return;
        }
        let bg = if self.theme.dark {
            Color32::from_rgb(0x1f, 0x1f, 0x1f)
        } else {
            Color32::from_rgb(0xff, 0xff, 0xff)
        };
        let border = self.theme.border;
        let muted = self.theme.header_text;
        let text_color = self.theme.text;
        let mut picked = None;
        let pos = egui::pos2(anchor.left(), anchor.bottom() + 2.0);
        egui::Area::new(egui::Id::new("formula-suggest"))
            .fixed_pos(pos)
            .order(egui::Order::Tooltip)
            .show(ui.ctx(), |ui| {
                egui::Frame::NONE
                    .fill(bg)
                    .stroke(Stroke::new(1.0, border))
                    .inner_margin(4.0)
                    .show(ui, |ui| {
                        ui.set_width(310.0);
                        for (index, item) in context.items.iter().enumerate() {
                            let selected = index == self.suggest_index;
                            let response = ui
                                .add(
                                    egui::Button::new(
                                        RichText::new(format!(
                                            "{}   {}",
                                            item.name, item.description
                                        ))
                                        .size(12.0)
                                        .color(text_color),
                                    )
                                    .frame(false)
                                    .selected(selected),
                                )
                                .on_hover_text(format!(
                                    "{} · {}\n{}",
                                    item.category, item.description, item.example
                                ));
                            if response.clicked() {
                                picked = Some(index);
                            }
                        }
                        ui.label(
                            RichText::new("↑↓ 选择 · Enter/Tab 插入 · Esc 关闭")
                                .size(10.0)
                                .color(muted),
                        );
                    });
            });
        if let Some(index) = picked {
            self.suggest_index = index;
            self.apply_suggestion();
        }
    }

    fn insert_reference(&mut self, range: Range) {
        let Some(edit) = &mut self.editing else {
            return;
        };
        let reference = range.label();
        let cursor = self.edit_cursor.min(edit.text.chars().count());
        let byte = char_to_byte(&edit.text, cursor);
        edit.text.insert_str(byte, &reference);
        let caret = cursor + reference.chars().count();
        self.edit_cursor = caret;
        self.pending_cursor = Some(caret);
        edit.request_focus = true;
        self.grid.suppress_commit = true;
        self.grid.reference_ranges = crate::core::references::parse_formula_refs(&edit.text);
    }

    fn begin_link(&mut self) {
        let range = self.model.primary_range();
        if range.c1 != range.c2 {
            self.notify("关联源需要位于同一列，请选择单列区域");
            return;
        }
        let side = LinkSide {
            sheet_id: self.model.active_sheet_id.clone(),
            col: range.c1,
            r1: range.r1,
            r2: range.r2,
        };
        self.link_draft = Some(side);
        self.notify("已设置关联源，请切换到目标工作表并选择目标列，然后建立关联");
    }

    fn confirm_link(&mut self) {
        let Some(source) = self.link_draft.clone() else {
            return;
        };
        let range = self.model.primary_range();
        if range.c1 != range.c2 {
            self.notify("目标列需要位于同一列，请选择单列区域");
            return;
        }
        let target = LinkSide {
            sheet_id: self.model.active_sheet_id.clone(),
            col: range.c1,
            r1: range.r1,
            r2: range.r2,
        };
        if source == target {
            self.notify("关联源与目标相同");
            return;
        }
        let duplicate = self.model.workbook.links.iter().any(|link| {
            (link.a == source && link.b == target) || (link.a == target && link.b == source)
        });
        if duplicate {
            self.link_draft = None;
            self.notify("该关联已经存在");
            return;
        }
        self.model.add_link(source, target);
        self.link_draft = None;
        self.notify("关联已建立：Alt + 点击字段可跳转");
    }

    fn navigate_link_back(&mut self) {
        let Some((sheet_id, selection)) = self.link_history.pop() else {
            self.notify("没有可返回的关联跳转");
            return;
        };
        if sheet_id != self.model.active_sheet_id {
            self.model.set_active_sheet(&sheet_id);
        }
        let active = selection.active;
        self.model.restore_selection(selection);
        self.grid.reveal(&mut self.model, active.r, active.c);
    }

    fn navigate_link(&mut self, pos: Pos) {
        let matches = self
            .model
            .lookup_links(&self.model.active_sheet_id, pos.r, pos.c);
        let Some(hit) = matches.first() else {
            return;
        };
        let Some(cell) = hit.cells.first() else {
            return;
        };
        self.link_history.push((
            self.model.active_sheet_id.clone(),
            self.model.selection.clone(),
        ));
        if self.link_history.len() > 50 {
            self.link_history.remove(0);
        }
        let target_sheet = hit.target_sheet_id.clone();
        let sheet_changed = target_sheet != self.model.active_sheet_id;
        if sheet_changed {
            self.model.set_active_sheet(&target_sheet);
        }
        self.model
            .select_range(Range::single(cell.r, cell.c), false);
        for extra in hit.cells.iter().skip(1) {
            self.model
                .select_range(Range::single(extra.r, extra.c), true);
        }
        self.grid.reveal(&mut self.model, cell.r, cell.c);
        self.notify(if hit.cells.len() > 1 {
            format!("已跳转到 {} 个匹配", hit.cells.len())
        } else {
            format!("已跳转到 {}", cell_label(cell.r, cell.c))
        });
    }

    fn open_filter_menu(&mut self, col: u32, pos: egui::Pos2) {
        let Some(filter) = self.model.sheet().filter_range else {
            return;
        };
        if col < filter.c1 || col > filter.c2 {
            return;
        }
        let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
        let mut truncated = false;
        for r in filter.r1 + 1..=filter.r2 {
            let text = self.model.display_text(self.model.sheet(), r, col);
            if let Some(count) = counts.get_mut(&text) {
                *count += 1;
            } else if counts.len() < 5000 {
                counts.insert(text, 1);
            } else {
                truncated = true;
            }
        }
        let mut values: Vec<FilterValue> = counts
            .into_iter()
            .map(|(value, count)| FilterValue { value, count })
            .collect();
        values.sort_by(|a, b| {
            a.value
                .to_lowercase()
                .cmp(&b.value.to_lowercase())
                .then_with(|| a.value.cmp(&b.value))
        });
        let condition = self.model.sheet().filter_conditions.get(&col);
        let selected: HashSet<String> = match condition {
            Some(condition) => values
                .iter()
                .filter(|item| condition.contains(&item.value))
                .map(|item| item.value.clone())
                .collect(),
            None => values.iter().map(|item| item.value.clone()).collect(),
        };
        self.filter_menu = Some(FilterMenuState {
            col,
            pos,
            values,
            selected,
            search: String::new(),
            truncated,
        });
        self.context_menu = None;
    }

    fn show_cell_editor(&mut self, ui: &mut Ui) {
        if self.editing.is_none() {
            return;
        }
        let suppress_commit = self.grid.suppress_commit;
        self.grid.suppress_commit = false;
        let mut escape = ui.input(|i| i.key_pressed(Key::Escape));
        let modifiers = ui.input(|i| i.modifiers);
        let focus_cell = self
            .editing
            .as_ref()
            .is_some_and(|edit| edit.focus == EditFocus::Cell);
        let suggest_active = focus_cell && self.formula_suggest.is_some();
        let escape_dismiss = suggest_active && escape;
        if escape_dismiss {
            escape = false;
            self.formula_suggest = None;
            self.suggest_dismissed = true;
            ui.input_mut(|i| {
                i.events.retain(|event| {
                    !matches!(
                        event,
                        egui::Event::Key {
                            key: Key::Escape,
                            pressed: true,
                            ..
                        }
                    )
                });
            });
        }
        let plain_enter = ui.input(|i| i.key_pressed(Key::Enter) && !i.modifiers.alt);
        let tab = ui.input(|i| i.key_pressed(Key::Tab));
        let apply_suggestion = suggest_active && (plain_enter || tab) && !modifiers.alt;
        if suggest_active {
            let len = self
                .formula_suggest
                .as_ref()
                .map(|context| context.items.len())
                .unwrap_or(0);
            if len > 0 && ui.input(|i| i.key_pressed(Key::ArrowDown)) {
                self.suggest_index = (self.suggest_index + 1) % len;
                ui.input_mut(|i| {
                    i.events.retain(|event| {
                        !matches!(
                            event,
                            egui::Event::Key {
                                key: Key::ArrowDown,
                                pressed: true,
                                ..
                            }
                        )
                    })
                });
            }
            if len > 0 && ui.input(|i| i.key_pressed(Key::ArrowUp)) {
                self.suggest_index = (self.suggest_index + len - 1) % len;
                ui.input_mut(|i| {
                    i.events.retain(|event| {
                        !matches!(
                            event,
                            egui::Event::Key {
                                key: Key::ArrowUp,
                                pressed: true,
                                ..
                            }
                        )
                    })
                });
            }
        }
        if plain_enter || tab {
            let consume_enter = plain_enter;
            let consume_tab = tab;
            ui.input_mut(|i| {
                i.events.retain(|event| {
                    !(consume_enter
                        && matches!(
                            event,
                            egui::Event::Key {
                                key: Key::Enter,
                                pressed: true,
                                modifiers,
                                ..
                            } if !modifiers.alt
                        ))
                        && !(consume_tab
                            && matches!(
                                event,
                                egui::Event::Key {
                                    key: Key::Tab,
                                    pressed: true,
                                    ..
                                }
                            ))
                });
            });
        }

        let mut commit = false;
        let mut move_dir = None;
        let changed;
        {
            let edit = self.editing.as_mut().expect("editing");
            let focus_cell = edit.focus == EditFocus::Cell;
            let Some(rect) = self.grid.cell_rect(edit.pos.r, edit.pos.c) else {
                return;
            };
            let editor_rect = rect.shrink(1.0);
            let response = ui.put(
                editor_rect,
                TextEdit::multiline(&mut edit.text)
                    .id(egui::Id::new("grid-cell-editor"))
                    .frame(egui::Frame::NONE)
                    .margin(Margin::symmetric(4, 2))
                    .font(FontId::new(13.0, FontFamily::Proportional))
                    .desired_rows(1),
            );
            if edit.request_focus && focus_cell {
                response.request_focus();
                edit.request_focus = false;
                edit.focused = true;
            }
            let id = egui::Id::new("grid-cell-editor");
            if let Some(state) = egui::text_edit::TextEditState::load(ui.ctx(), id)
                && let Some(range) = state.cursor.char_range()
            {
                self.edit_cursor = range.primary.index.into();
            }
            if let Some(caret) = self.pending_cursor.take()
                && let Some(mut state) = egui::text_edit::TextEditState::load(ui.ctx(), id)
            {
                state
                    .cursor
                    .set_char_range(Some(egui::text::CCursorRange::one(
                        egui::text::CCursor::new(caret),
                    )));
                state.store(ui.ctx(), id);
            }
            changed = response.changed();
            if edit.focused
                && response.lost_focus()
                && self.grid.point_range.is_none()
                && !suppress_commit
            {
                commit = true;
            }
            if self.grid.point_range.is_some() {
                // 公式点选引用时保持编辑会话，不因点击网格而提交。
                response.request_focus();
                edit.request_focus = false;
                edit.focused = true;
            }
            if plain_enter && !apply_suggestion {
                commit = true;
                move_dir = Some((if modifiers.shift { -1 } else { 1 }, 0));
            }
            if tab && !apply_suggestion {
                commit = true;
                move_dir = Some((0, if modifiers.shift { -1 } else { 1 }));
            }
        }
        if changed {
            self.suggest_dismissed = false;
            if let Some(edit) = &self.editing {
                self.grid.reference_ranges =
                    crate::core::references::parse_formula_refs(&edit.text);
            }
        }
        if escape {
            self.cancel_edit();
            return;
        }
        if apply_suggestion {
            self.apply_suggestion();
        } else {
            let refresh = self
                .editing
                .as_ref()
                .is_some_and(|edit| edit.focus == EditFocus::Cell);
            if refresh {
                let caret = self.edit_cursor;
                self.refresh_formula_suggestions(caret);
            }
        }
        if commit {
            self.commit_edit(move_dir);
        }
        if let Some(edit) = &self.editing
            && let Some(rect) = self.grid.cell_rect(edit.pos.r, edit.pos.c)
        {
            self.show_formula_suggest(ui, rect);
        }
    }

    fn open_find(&mut self) {
        self.commit_edit(None);
        self.find.open = true;
        self.find.focus_query = true;
        self.context_menu = None;
        self.filter_menu = None;
        self.format_painter = None;
    }

    fn recompute_find(&mut self) {
        self.find.matches = self.model.find_matches(
            &self.find.query,
            self.find.case_sensitive,
            self.find.whole_cell,
        );
        self.find.index = 0;
        self.sync_find_highlights();
    }

    fn sync_find_highlights(&mut self) {
        let sheet_id = self.model.active_sheet_id.clone();
        self.grid.find_cells = self
            .find
            .matches
            .iter()
            .filter(|(id, _, _)| *id == sheet_id)
            .map(|(_, r, c)| Pos::new(*r, *c))
            .collect();
    }

    fn goto_find_match(&mut self, index: usize) {
        if self.find.matches.is_empty() {
            return;
        }
        let index = index % self.find.matches.len();
        self.find.index = index;
        let (sheet_id, r, c) = self.find.matches[index].clone();
        if sheet_id != self.model.active_sheet_id {
            self.model.set_active_sheet(&sheet_id);
        }
        self.model.select_range(Range::single(r, c), false);
        self.grid.reveal(&mut self.model, r, c);
        self.name_box = cell_label(r, c);
        self.sync_find_highlights();
    }

    fn find_next(&mut self, dir: i32) {
        if self.find.matches.is_empty() {
            self.recompute_find();
        }
        if self.find.matches.is_empty() {
            return;
        }
        let len = self.find.matches.len() as i64;
        let next = (self.find.index as i64 + dir as i64).rem_euclid(len) as usize;
        self.goto_find_match(next);
    }

    fn replace_current_match(&mut self) {
        let Some((sheet_id, r, c)) = self.find.matches.get(self.find.index).cloned() else {
            return;
        };
        let Some(sheet) = self.model.get_sheet(&sheet_id) else {
            return;
        };
        let raw = self.model.input_of(sheet, r, c);
        if raw.is_empty() {
            return;
        }
        let next = replace_occurrences(
            &raw,
            &self.find.query,
            &self.find.replace,
            self.find.case_sensitive,
        );
        if next != raw {
            self.model.set_cell_input(&sheet_id, r, c, &next);
        }
        let index = self.find.index;
        self.recompute_find();
        if !self.find.matches.is_empty() {
            self.goto_find_match(index.min(self.find.matches.len() - 1));
        }
    }

    fn replace_all_matches(&mut self) {
        if self.find.query.is_empty() || self.find.matches.is_empty() {
            return;
        }
        let query = self.find.query.clone();
        let replacement = self.find.replace.clone();
        let case_sensitive = self.find.case_sensitive;
        let matches = self.find.matches.clone();
        let mut per_sheet: std::collections::HashMap<String, Vec<crate::core::model::CellDraft>> =
            std::collections::HashMap::new();
        for (sheet_id, r, c) in matches {
            let Some(sheet) = self.model.get_sheet(&sheet_id) else {
                continue;
            };
            let raw = self.model.input_of(sheet, r, c);
            if raw.is_empty() {
                continue;
            }
            let next = replace_occurrences(&raw, &query, &replacement, case_sensitive);
            if next == raw {
                continue;
            }
            let parsed = parse_input(&next);
            let Some(mut cell) = parsed.cell else {
                continue;
            };
            let existing = sheet.get(r, c).and_then(|cell| cell.s);
            if let Some(patch) = parsed.style {
                let merged = merge_style(Some(self.model.workbook.styles.get(existing)), &patch);
                cell.s = Some(self.model.workbook.styles.intern(merged));
            } else {
                cell.s = existing;
            }
            per_sheet
                .entry(sheet_id)
                .or_default()
                .push(crate::core::model::CellDraft {
                    r,
                    c,
                    cell: Some(cell),
                });
        }
        let mut count = 0usize;
        for (sheet_id, drafts) in per_sheet {
            count += drafts.len();
            self.model.write_cells(&sheet_id, drafts, "全部替换");
        }
        self.notify(if count == 0 {
            "没有可替换的内容".to_owned()
        } else {
            format!("已替换 {count} 处")
        });
        self.recompute_find();
        if !self.find.matches.is_empty() {
            self.goto_find_match(0);
        }
    }

    fn show_find_dialog(&mut self, ctx: &egui::Context) {
        if !self.find.open {
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::Escape)) {
            self.find.open = false;
            self.grid.find_cells.clear();
            return;
        }
        let mut open = true;
        egui::Window::new("查找与替换")
            .id(egui::Id::new("find-dialog"))
            .collapsible(false)
            .resizable(false)
            .open(&mut open)
            .default_pos(egui::pos2(120.0, 96.0))
            .show(ctx, |ui| {
                ui.set_min_width(390.0);
                ui.horizontal(|ui| {
                    ui.label("查找");
                    let response = ui.add(
                        TextEdit::singleline(&mut self.find.query)
                            .id(egui::Id::new("find-query"))
                            .desired_width(260.0),
                    );
                    if self.find.focus_query {
                        response.request_focus();
                        self.find.focus_query = false;
                    }
                    if response.changed() {
                        self.recompute_find();
                    }
                    if response.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter)) {
                        self.find_next(1);
                    }
                });
                ui.horizontal(|ui| {
                    ui.label("替换");
                    ui.add(
                        TextEdit::singleline(&mut self.find.replace)
                            .id(egui::Id::new("find-replace"))
                            .desired_width(260.0),
                    );
                });
                ui.horizontal(|ui| {
                    let mut changed = false;
                    changed |= ui
                        .checkbox(&mut self.find.case_sensitive, "区分大小写")
                        .changed();
                    changed |= ui
                        .checkbox(&mut self.find.whole_cell, "单元格匹配")
                        .changed();
                    if changed {
                        self.recompute_find();
                    }
                    ui.label(
                        RichText::new(if self.find.matches.is_empty() {
                            "无结果".to_owned()
                        } else {
                            format!("{} / {}", self.find.index + 1, self.find.matches.len())
                        })
                        .size(11.0)
                        .color(self.theme.header_text),
                    );
                });
                ui.horizontal(|ui| {
                    if ui
                        .add_enabled(!self.find.matches.is_empty(), egui::Button::new("上一个"))
                        .clicked()
                    {
                        self.find_next(-1);
                    }
                    if ui
                        .add_enabled(!self.find.matches.is_empty(), egui::Button::new("下一个"))
                        .clicked()
                    {
                        self.find_next(1);
                    }
                    if ui.button("查找全部").clicked() {
                        self.find.show_all = !self.find.show_all;
                        if self.find.show_all {
                            self.recompute_find();
                        }
                    }
                    if ui
                        .add_enabled(!self.find.matches.is_empty(), egui::Button::new("替换"))
                        .clicked()
                    {
                        self.replace_current_match();
                    }
                    if ui
                        .add_enabled(
                            !self.find.query.is_empty() && !self.find.matches.is_empty(),
                            egui::Button::new("全部替换"),
                        )
                        .clicked()
                    {
                        self.replace_all_matches();
                    }
                });
                if self.find.show_all {
                    ui.separator();
                    let matches = self.find.matches.clone();
                    let mut clicked = None;
                    egui::ScrollArea::vertical()
                        .id_salt("find-results")
                        .max_height(240.0)
                        .show(ui, |ui| {
                            if matches.is_empty() {
                                ui.label("没有匹配结果");
                            }
                            for (index, (sheet_id, r, c)) in matches.iter().take(400).enumerate() {
                                let sheet_name = self
                                    .model
                                    .get_sheet(sheet_id)
                                    .map(|sheet| sheet.name.clone())
                                    .unwrap_or_default();
                                let text = self
                                    .model
                                    .get_sheet(sheet_id)
                                    .map(|sheet| self.model.display_text(sheet, *r, *c))
                                    .unwrap_or_default();
                                let label =
                                    format!("{sheet_name}  {}  {}", cell_label(*r, *c), text);
                                if ui
                                    .selectable_label(
                                        index == self.find.index,
                                        RichText::new(label).size(11.0),
                                    )
                                    .clicked()
                                {
                                    clicked = Some(index);
                                }
                            }
                        });
                    if let Some(index) = clicked {
                        self.goto_find_match(index);
                    }
                }
            });
        if !open {
            self.find.open = false;
            self.grid.find_cells.clear();
        }
        self.sync_find_highlights();
    }

    fn show_filter_menu(&mut self, ctx: &egui::Context) {
        let Some(mut menu) = self.filter_menu.take() else {
            return;
        };
        if ctx.input(|i| i.key_pressed(Key::Escape)) {
            return;
        }
        let bg = if self.theme.dark {
            Color32::from_rgb(0x22, 0x22, 0x22)
        } else {
            Color32::from_rgb(0xff, 0xff, 0xff)
        };
        let border = self.theme.border;
        let muted = self.theme.header_text;
        let mut apply = false;
        let mut clear = false;
        let mut close = false;
        let screen = ctx.content_rect();
        let width = 300.0;
        let height = 440.0;
        let pos = egui::pos2(
            menu.pos
                .x
                .max(screen.left() + 8.0)
                .min(screen.right() - width - 8.0),
            (menu.pos.y + 8.0)
                .max(screen.top() + 8.0)
                .min(screen.bottom() - height - 8.0),
        );
        egui::Area::new(egui::Id::new("filter-menu"))
            .fixed_pos(pos)
            .order(egui::Order::Foreground)
            .show(ctx, |ui| {
                egui::Frame::NONE
                    .fill(bg)
                    .stroke(Stroke::new(1.0, border))
                    .inner_margin(10.0)
                    .show(ui, |ui| {
                        ui.set_width(width);
                        ui.horizontal(|ui| {
                            ui.label(
                                RichText::new(format!("筛选 · {}", cell_label(0, menu.col)))
                                    .strong()
                                    .size(12.0),
                            );
                            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                if ui.small_button("×").clicked() {
                                    close = true;
                                }
                            });
                        });
                        ui.add(
                            TextEdit::singleline(&mut menu.search)
                                .id(egui::Id::new("filter-search"))
                                .hint_text("搜索筛选值")
                                .desired_width(f32::INFINITY),
                        );
                        let query = menu.search.trim().to_lowercase();
                        let matched: Vec<&FilterValue> = menu
                            .values
                            .iter()
                            .filter(|item| {
                                if query.is_empty() {
                                    return true;
                                }
                                let label = if item.value.is_empty() {
                                    "(空白)"
                                } else {
                                    item.value.as_str()
                                };
                                label.to_lowercase().contains(&query)
                            })
                            .collect();
                        let visible: Vec<&FilterValue> =
                            matched.iter().copied().take(600).collect();
                        let all_selected =
                            !menu.values.is_empty() && menu.selected.len() >= menu.values.len();
                        ui.horizontal(|ui| {
                            let mut checked = all_selected;
                            if ui.checkbox(&mut checked, "全选").changed() {
                                if all_selected {
                                    menu.selected.clear();
                                } else {
                                    menu.selected =
                                        menu.values.iter().map(|v| v.value.clone()).collect();
                                }
                            }
                            ui.label(
                                RichText::new(format!(
                                    "已选 {} / {}",
                                    menu.selected.len(),
                                    menu.values.len()
                                ))
                                .size(10.0)
                                .color(muted),
                            );
                        });
                        egui::ScrollArea::vertical()
                            .id_salt("filter-values")
                            .max_height(280.0)
                            .show(ui, |ui| {
                                if visible.is_empty() {
                                    ui.label(RichText::new("没有匹配的筛选值").size(11.0));
                                }
                                for item in visible {
                                    let label = if item.value.is_empty() {
                                        "(空白)".to_owned()
                                    } else {
                                        item.value.clone()
                                    };
                                    let mut checked = menu.selected.contains(&item.value);
                                    if ui
                                        .checkbox(
                                            &mut checked,
                                            format!("{label}  ({})", item.count),
                                        )
                                        .changed()
                                    {
                                        if checked {
                                            menu.selected.insert(item.value.clone());
                                        } else {
                                            menu.selected.remove(&item.value);
                                        }
                                    }
                                }
                            });
                        if matched.len() > 600 {
                            ui.label(
                                RichText::new(format!(
                                    "还有 {} 项，请使用搜索缩小范围",
                                    matched.len() - 600
                                ))
                                .size(10.0)
                                .color(muted),
                            );
                        }
                        if menu.truncated {
                            ui.label(
                                RichText::new("不同值超过 5000 个，仅统计了前 5000 个")
                                    .size(10.0)
                                    .color(muted),
                            );
                        }
                        ui.separator();
                        ui.horizontal(|ui| {
                            if ui.button("清除筛选").clicked() {
                                clear = true;
                            }
                            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                                if ui.button("确定").clicked() {
                                    apply = true;
                                }
                                if ui.button("取消").clicked() {
                                    close = true;
                                }
                            });
                        });
                    });
            });
        if apply {
            self.filter_menu = Some(menu);
            self.apply_filter_menu();
        } else if clear {
            self.model.set_filter_condition(menu.col, None);
            self.notify(format!("已清除 {} 列筛选", cell_label(0, menu.col)));
            self.grid.scroll_y = 0.0;
        } else if !close {
            self.filter_menu = Some(menu);
        }
    }

    fn compare_selections(&mut self) {
        let ranges = self.model.selection.ranges.clone();
        if ranges.len() < 2 {
            self.notify("请按住 Ctrl 拖选第二块区域，再点击区域对比");
            return;
        }
        let a = ranges[1];
        let b = ranges[0];
        let size_a = (a.r2 - a.r1 + 1, a.c2 - a.c1 + 1);
        let size_b = (b.r2 - b.r1 + 1, b.c2 - b.c1 + 1);
        if size_a != size_b {
            self.notify(format!(
                "两块区域尺寸不同：{}×{} 与 {}×{}",
                size_a.0, size_a.1, size_b.0, size_b.1
            ));
            return;
        }
        let mut diffs = Vec::new();
        for dr in 0..size_a.0 {
            for dc in 0..size_a.1 {
                let ar = a.r1 + dr;
                let ac = a.c1 + dc;
                let br = b.r1 + dr;
                let bc = b.c1 + dc;
                let left = self.model.display_text(self.model.sheet(), ar, ac);
                let right = self.model.display_text(self.model.sheet(), br, bc);
                if left != right {
                    diffs.push((br, bc, left, right));
                }
            }
        }
        let total = (size_a.0 as u64) * (size_a.1 as u64);
        let mut cells = HashSet::new();
        for (dr, dc, _, _) in &diffs {
            cells.insert(Pos::new(*dr, *dc));
            cells.insert(Pos::new(a.r1 + (*dr - b.r1), a.c1 + (*dc - b.c1)));
        }
        self.grid.diff_cells = cells.into_iter().collect();
        self.compare = Some(CompareState {
            range_a: a,
            range_b: b,
            diffs,
            total,
        });
        self.notify("区域对比完成");
    }

    fn show_compare_dialog(&mut self, ctx: &egui::Context) {
        let Some(compare) = &self.compare else {
            return;
        };
        let mut open = true;
        egui::Window::new("区域对比")
            .collapsible(false)
            .resizable(true)
            .open(&mut open)
            .default_width(460.0)
            .show(ctx, |ui| {
                ui.label(format!(
                    "{} 对比 {} · 共 {} 个单元格 · 差异 {} 个",
                    compare.range_a.label(),
                    compare.range_b.label(),
                    compare.total,
                    compare.diffs.len()
                ));
                ui.separator();
                if compare.diffs.is_empty() {
                    ui.label("两块区域完全一致");
                } else {
                    egui::ScrollArea::vertical()
                        .id_salt("compare-results")
                        .max_height(320.0)
                        .show(ui, |ui| {
                            for (r, c, left, right) in compare.diffs.iter().take(500) {
                                ui.label(format!(
                                    "{}   {}  ≠  {}",
                                    cell_label(*r, *c),
                                    if left.is_empty() { "(空)" } else { left },
                                    if right.is_empty() { "(空)" } else { right }
                                ));
                            }
                        });
                    if compare.diffs.len() > 500 {
                        ui.label(format!(
                            "仅显示前 500 条，共 {} 条差异",
                            compare.diffs.len()
                        ));
                    }
                }
            });
        if !open {
            self.compare = None;
            self.grid.diff_cells.clear();
        }
    }

    fn open_import_dialog(&mut self, workbook: Workbook, label: impl Into<String>) {
        if workbook.sheets.is_empty() {
            self.notify("文件中没有工作表");
            return;
        }
        let selected = workbook
            .sheets
            .iter()
            .map(|sheet| sheet.id.clone())
            .collect();
        self.import_dialog = Some(ImportDialogState {
            label: label.into(),
            workbook,
            selected,
            append: false,
        });
        self.context_menu = None;
        self.filter_menu = None;
    }

    fn apply_import(&mut self) {
        let Some(state) = self.import_dialog.take() else {
            return;
        };
        let ids: Vec<String> = state
            .workbook
            .sheets
            .iter()
            .filter(|sheet| state.selected.contains(&sheet.id))
            .map(|sheet| sheet.id.clone())
            .collect();
        if ids.is_empty() {
            self.notify("请至少选择一张工作表");
            self.import_dialog = Some(state);
            return;
        }
        if state.append {
            let created = self.model.append_workbook(state.workbook, &ids);
            if created.is_empty() {
                self.notify("没有追加任何工作表");
                return;
            }
            self.grid.scroll_x = 0.0;
            self.grid.scroll_y = 0.0;
            self.name_box = cell_label(0, 0);
            self.notify(format!("已追加 {} 张工作表", created.len()));
        } else if ids.len() == state.workbook.sheets.len() {
            // 全选替换：直接移交工作簿，避免大文件再复制一份。
            let count = state.workbook.sheets.len();
            self.replace_workbook(state.workbook, false);
            self.notify(format!("已导入 {count} 张工作表"));
        } else {
            let mut filtered = Workbook::new(false);
            crate::core::merge::append_sheets(&mut filtered, &state.workbook, &ids);
            self.replace_workbook(filtered, false);
            self.notify(format!("已导入 {} 张工作表", ids.len()));
        }
    }

    fn show_import_dialog(&mut self, ctx: &egui::Context) {
        let Some(state) = &mut self.import_dialog else {
            return;
        };
        let mut open = true;
        let mut accept = false;
        let mut cancel = false;
        let sheets: Vec<(String, String)> = state
            .workbook
            .sheets
            .iter()
            .map(|sheet| (sheet.id.clone(), sheet.name.clone()))
            .collect();
        egui::Window::new("导入工作表")
            .collapsible(false)
            .resizable(false)
            .open(&mut open)
            .default_width(360.0)
            .show(ctx, |ui| {
                ui.label(
                    RichText::new(&state.label)
                        .size(11.0)
                        .color(self.theme.header_text),
                );
                ui.horizontal(|ui| {
                    ui.checkbox(&mut state.append, "追加到当前工作簿");
                    ui.label(
                        RichText::new("取消勾选则替换当前工作簿")
                            .size(10.0)
                            .color(self.theme.header_text),
                    );
                });
                ui.separator();
                ui.horizontal(|ui| {
                    let all = sheets.iter().all(|(id, _)| state.selected.contains(id));
                    let mut checked = all;
                    if ui.checkbox(&mut checked, "全选").changed() {
                        if checked {
                            state.selected = sheets.iter().map(|(id, _)| id.clone()).collect();
                        } else {
                            state.selected.clear();
                        }
                    }
                    ui.label(
                        RichText::new(format!("已选 {} / {}", state.selected.len(), sheets.len()))
                            .size(10.0)
                            .color(self.theme.header_text),
                    );
                });
                egui::ScrollArea::vertical()
                    .id_salt("import-sheets")
                    .max_height(260.0)
                    .show(ui, |ui| {
                        for (id, name) in &sheets {
                            let mut checked = state.selected.contains(id);
                            if ui.checkbox(&mut checked, name).changed() {
                                if checked {
                                    state.selected.insert(id.clone());
                                } else {
                                    state.selected.remove(id);
                                }
                            }
                        }
                    });
                ui.separator();
                ui.horizontal(|ui| {
                    if ui.button("取消").clicked() {
                        cancel = true;
                    }
                    if ui.button("导入").clicked() {
                        accept = true;
                    }
                });
            });
        if accept {
            self.apply_import();
        } else if !open || cancel {
            self.import_dialog = None;
        }
    }

    fn handle_dropped_files(&mut self, ctx: &egui::Context) {
        self.drag_hover = ctx.input(|i| !i.raw.hovered_files.is_empty());
        let dropped = ctx.input(|i| i.raw.dropped_files.clone());
        if dropped.is_empty() {
            return;
        }
        let paths: Vec<std::path::PathBuf> = dropped
            .into_iter()
            .map(|file| file.path().to_path_buf())
            .collect();
        if paths.is_empty() {
            self.notify("拖入的文件没有本地路径");
            return;
        }
        let is_ext = |path: &std::path::Path, list: &[&str]| {
            path.extension()
                .and_then(|ext| ext.to_str())
                .map(|ext| list.contains(&ext.to_lowercase().as_str()))
                .unwrap_or(false)
        };
        if let Some(path) = paths.iter().find(|path| {
            path.to_string_lossy()
                .to_lowercase()
                .ends_with(".gridsheet.gz")
        }) {
            self.queue_load(PendingLoad::Archive(path.clone()), "正在打开存档…", ctx);
            return;
        }

        let xlsx_paths: Vec<std::path::PathBuf> = paths
            .iter()
            .filter(|path| is_ext(path, &["xlsx", "xlsm"]))
            .cloned()
            .collect();
        if !xlsx_paths.is_empty() {
            self.queue_load(PendingLoad::Xlsx(xlsx_paths), "正在导入 xlsx…", ctx);
            return;
        }

        let csv_paths: Vec<std::path::PathBuf> = paths
            .iter()
            .filter(|path| is_ext(path, &["csv", "txt", "tsv"]))
            .cloned()
            .collect();
        if !csv_paths.is_empty() {
            self.queue_load(PendingLoad::Csv(csv_paths), "正在导入 CSV…", ctx);
            return;
        }
        self.notify("不支持的文件类型：可导入 xlsx / CSV / .gridsheet.gz");
    }

    fn queue_load(&mut self, task: PendingLoad, label: &str, ctx: &egui::Context) {
        self.pending_load = Some(task);
        self.loading_label = Some(label.to_owned());
        ctx.request_repaint();
    }

    fn execute_pending_load(&mut self) {
        let Some(task) = self.pending_load.take() else {
            return;
        };
        match task {
            PendingLoad::Benchmark => {
                self.replace_workbook(create_benchmark_workbook(200_000), true);
                self.notify("已生成 20 万行压测数据");
            }
            PendingLoad::Archive(path) => match archive::load_archive(&path) {
                Ok((workbook, index)) => {
                    let name = path
                        .file_name()
                        .and_then(|name| name.to_str())
                        .unwrap_or("存档");
                    self.replace_workbook(workbook, false);
                    if let Some(sheet) = self.model.workbook.sheets.get(index) {
                        let id = sheet.id.clone();
                        self.model.set_active_sheet(&id);
                    }
                    self.notify(format!("已打开存档：{name}"));
                }
                Err(err) => self.notify(format!("存档导入失败：{err}")),
            },
            PendingLoad::Xlsx(paths) => {
                if paths.len() == 1 {
                    // 单文件直接使用读取结果，避免再克隆/复制一份 20MB+ 工作簿。
                    let path = &paths[0];
                    match xlsx::read_xlsx_guarded(path) {
                        Ok(workbook) => {
                            let label = path
                                .file_name()
                                .and_then(|name| name.to_str())
                                .unwrap_or("xlsx")
                                .to_owned();
                            self.open_import_dialog(workbook, label);
                        }
                        Err(err) => self.notify(format!("xlsx 导入失败：{err}")),
                    }
                } else {
                    let mut combined = Workbook::new(false);
                    let mut error = None;
                    for path in &paths {
                        match xlsx::read_xlsx_guarded(path) {
                            Ok(workbook) => {
                                crate::core::merge::append_sheets(&mut combined, &workbook, &[]);
                            }
                            Err(err) => error = Some(err),
                        }
                    }
                    if let Some(err) = error {
                        self.notify(format!("xlsx 导入失败：{err}"));
                    }
                    if !combined.sheets.is_empty() {
                        self.open_import_dialog(combined, format!("{} 个 xlsx 文件", paths.len()));
                    }
                }
            }
            PendingLoad::Csv(paths) => match csv::import_csv_files(&paths) {
                Ok(workbook) => {
                    let label = if paths.len() == 1 {
                        paths[0]
                            .file_name()
                            .and_then(|name| name.to_str())
                            .unwrap_or("CSV")
                            .to_owned()
                    } else {
                        format!("{} 个 CSV 文件", paths.len())
                    };
                    self.open_import_dialog(workbook, label);
                }
                Err(err) => self.notify(format!("CSV 导入失败：{err}")),
            },
        }
        self.loading_label = None;
    }

    fn show_sheet_dialogs(&mut self, ctx: &egui::Context) {
        if let Some((id, mut name)) = self.rename_sheet.take() {
            let mut open = true;
            let mut accept = false;
            egui::Window::new("重命名工作表")
                .collapsible(false)
                .resizable(false)
                .open(&mut open)
                .show(ctx, |ui| {
                    ui.set_min_width(240.0);
                    let response = ui.add(
                        TextEdit::singleline(&mut name)
                            .id(egui::Id::new("rename-sheet-input"))
                            .desired_width(f32::INFINITY),
                    );
                    response.request_focus();
                    if ui.input(|i| i.key_pressed(Key::Enter)) {
                        accept = true;
                    }
                    ui.horizontal(|ui| {
                        if ui.button("确定").clicked() {
                            accept = true;
                        }
                        if ui.button("取消").clicked() {
                            accept = false;
                        }
                    });
                });
            if accept && open {
                self.model.rename_sheet(&id, &name);
                self.notify("已重命名工作表");
            } else if open {
                self.rename_sheet = Some((id, name));
            }
        }
        if let Some(id) = self.confirm_delete_sheet.clone() {
            let mut open = true;
            let mut confirm = false;
            egui::Window::new("删除工作表")
                .collapsible(false)
                .resizable(false)
                .open(&mut open)
                .show(ctx, |ui| {
                    ui.label("确定删除当前工作表？此操作不可撤销。");
                    if ui.button("删除").clicked() {
                        confirm = true;
                    }
                });
            if confirm {
                if self.model.remove_sheet(&id) {
                    if self
                        .link_draft
                        .as_ref()
                        .is_some_and(|draft| draft.sheet_id == id)
                    {
                        self.link_draft = None;
                    }
                    self.link_history.retain(|(sheet_id, _)| sheet_id != &id);
                    self.notify("已删除工作表");
                } else {
                    self.notify("至少需要保留一个工作表");
                }
                self.confirm_delete_sheet = None;
            } else if open {
                self.confirm_delete_sheet = Some(id);
            } else {
                self.confirm_delete_sheet = None;
            }
        }
    }

    fn show_context_menu(&mut self, ctx: &egui::Context) {
        let Some((_pos, screen_pos)) = self.context_menu else {
            return;
        };
        let mut close = false;
        let bg = if self.theme.dark {
            Color32::from_rgb(0x22, 0x22, 0x22)
        } else {
            Color32::from_rgb(0xff, 0xff, 0xff)
        };
        let area = egui::Area::new(egui::Id::new("grid-context"))
            .fixed_pos(screen_pos)
            .order(egui::Order::Foreground)
            .show(ctx, |ui| {
                egui::Frame::NONE
                    .fill(bg)
                    .stroke(Stroke::new(1.0, self.theme.border))
                    .inner_margin(4.0)
                    .show(ui, |ui| {
                        ui.set_min_width(176.0);
                        if ui.button("复制").clicked() {
                            self.copy_selection(false);
                            close = true;
                        }
                        if ui.button("剪切").clicked() {
                            self.copy_selection(true);
                            close = true;
                        }
                        if ui.button("粘贴").clicked() {
                            self.paste_from_clipboard();
                            close = true;
                        }
                        ui.separator();
                        if ui.button("清除内容").clicked() {
                            self.clear_selection(true);
                            close = true;
                        }
                        if ui.button("清除格式").clicked() {
                            let sheet_id = self.model.active_sheet_id.clone();
                            let range = self.model.primary_range();
                            self.model.clear_styles(&sheet_id, range);
                            close = true;
                        }
                        ui.separator();
                        if ui.button("合并单元格").clicked() {
                            self.merge_cells();
                            close = true;
                        }
                        if ui.button("取消合并").clicked() {
                            self.unmerge_cells();
                            close = true;
                        }
                        ui.separator();
                        if ui.button("在上方插入行").clicked() {
                            let r = self.model.selection.active.r;
                            self.model.insert_rows(r, 1);
                            close = true;
                        }
                        if ui.button("在下方插入行").clicked() {
                            let r = self.model.selection.active.r + 1;
                            self.model.insert_rows(r, 1);
                            close = true;
                        }
                        if ui.button("在左侧插入列").clicked() {
                            let c = self.model.selection.active.c;
                            self.model.insert_cols(c, 1);
                            close = true;
                        }
                        if ui.button("删除选中行").clicked() {
                            let range = self.model.primary_range();
                            self.model.delete_rows(range.r1, range.r2 - range.r1 + 1);
                            close = true;
                        }
                        if ui.button("删除选中列").clicked() {
                            let range = self.model.primary_range();
                            self.model.delete_cols(range.c1, range.c2 - range.c1 + 1);
                            close = true;
                        }
                    });
            });
        let primary_outside =
            ctx.input(|i| i.pointer.primary_clicked()) && area.response.clicked_elsewhere();
        if close || primary_outside {
            self.context_menu = None;
        }
    }

    fn show_toast(&mut self, ctx: &egui::Context) {
        let Some((text, _)) = &self.toast else {
            return;
        };
        let mut close = false;
        egui::Area::new(egui::Id::new("grid-toast"))
            .anchor(Align2::CENTER_BOTTOM, Vec2::new(0.0, -42.0))
            .order(egui::Order::Foreground)
            .show(ctx, |ui| {
                egui::Frame::NONE
                    .fill(if self.theme.dark {
                        Color32::from_rgb(0x2a, 0x2a, 0x2a)
                    } else {
                        Color32::from_rgb(0x11, 0x11, 0x11)
                    })
                    .inner_margin(Margin::symmetric(14, 8))
                    .show(ui, |ui| {
                        ui.label(RichText::new(text).color(Color32::WHITE).size(12.0));
                    });
            });
        let now = ctx.input(|i| i.time);
        let lifetime = if text.chars().count() > 28 { 6.0 } else { 1.8 };
        if let Some((_, started)) = &mut self.toast {
            if *started == 0.0 {
                *started = now;
            } else if now - *started > lifetime {
                close = true;
            }
        }
        if close {
            self.toast = None;
        }
    }

    fn header(&mut self, ui: &mut Ui) {
        let muted = if self.theme.dark {
            Color32::from_rgb(0xb3, 0xb3, 0xb3)
        } else {
            Color32::from_rgb(0x66, 0x66, 0x66)
        };
        ui.horizontal_centered(|ui| {
            ui.add_space(4.0);
            ui.label(RichText::new("▦").size(22.0).color(self.theme.text));
            ui.label(RichText::new("GridSheet").size(15.0).color(self.theme.text));
            ui.label(RichText::new("格子").size(13.0).color(muted));
            ui.add_space(12.0);
            ui.menu_button("文件", |ui| {
                if ui.button("新建空白工作簿").clicked() {
                    self.new_blank();
                    ui.close();
                }
                if ui.button("载入示例工作簿").clicked() {
                    self.load_sample();
                    ui.close();
                }
                ui.separator();
                if ui.button("生成 20 万行压测数据").clicked() {
                    self.queue_load(
                        PendingLoad::Benchmark,
                        "正在生成 20 万行压测数据…",
                        ui.ctx(),
                    );
                    ui.close();
                }
                ui.separator();
                if ui.button("导入 xlsx…").clicked() {
                    ui.close();
                    if let Some(path) = rfd::FileDialog::new()
                        .add_filter("Excel 工作簿", &["xlsx", "xlsm"])
                        .pick_file()
                    {
                        self.queue_load(PendingLoad::Xlsx(vec![path]), "正在导入 xlsx…", ui.ctx());
                    }
                }
                if ui.button("导出 xlsx…").clicked() {
                    ui.close();
                    if let Some(path) = rfd::FileDialog::new()
                        .add_filter("Excel 工作簿", &["xlsx"])
                        .set_file_name("gridsheet.xlsx")
                        .save_file()
                    {
                        match xlsx::write_xlsx(&self.model, &path) {
                            Ok(()) => self.notify("已导出 xlsx"),
                            Err(err) => self.notify(format!("导出失败：{err}")),
                        }
                    }
                }
                ui.separator();
                if ui.button("导入 CSV…").clicked() {
                    ui.close();
                    if let Some(paths) = rfd::FileDialog::new()
                        .add_filter("CSV", &["csv"])
                        .pick_files()
                    {
                        self.queue_load(PendingLoad::Csv(paths), "正在导入 CSV…", ui.ctx());
                    }
                }
                if ui.button("导出 CSV…").clicked() {
                    ui.close();
                    if let Some(path) = rfd::FileDialog::new()
                        .add_filter("CSV", &["csv"])
                        .set_file_name("gridsheet.csv")
                        .save_file()
                    {
                        let text = csv::export_csv(&self.model);
                        match std::fs::write(&path, text) {
                            Ok(()) => self.notify("已导出 CSV"),
                            Err(err) => self.notify(format!("导出 CSV 失败：{err}")),
                        }
                    }
                }
                ui.separator();
                if ui.button("打开 .gridsheet.gz 存档…").clicked() {
                    ui.close();
                    if let Some(path) = rfd::FileDialog::new()
                        .add_filter("GridSheet 存档", &["gz"])
                        .pick_file()
                    {
                        self.queue_load(PendingLoad::Archive(path), "正在打开存档…", ui.ctx());
                    }
                }
                if ui.button("导出 .gridsheet.gz 存档…").clicked() {
                    ui.close();
                    if let Some(path) = rfd::FileDialog::new()
                        .add_filter("GridSheet 存档", &["gz"])
                        .set_file_name("gridsheet.gridsheet.gz")
                        .save_file()
                    {
                        match archive::save_archive(&self.model, &path) {
                            Ok(()) => self.notify("已导出存档"),
                            Err(err) => self.notify(format!("存档导出失败：{err}")),
                        }
                    }
                }
            });
            ui.menu_button("视图", |ui| {
                if ui.button("放大").clicked() {
                    self.grid.zoom = clamp(self.grid.zoom + 0.1, 0.5, 2.0);
                    ui.close();
                }
                if ui.button("缩小").clicked() {
                    self.grid.zoom = clamp(self.grid.zoom - 0.1, 0.5, 2.0);
                    ui.close();
                }
                if ui.button("恢复 100%").clicked() {
                    self.grid.zoom = 1.0;
                    ui.close();
                }
            });
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                let icon = if self.theme.dark {
                    egui_phosphor::regular::SUN
                } else {
                    egui_phosphor::regular::MOON
                };
                if ui
                    .add(egui::Button::new(RichText::new(icon).size(16.0)).frame(false))
                    .on_hover_text("切换深浅主题")
                    .clicked()
                {
                    self.theme = if self.theme.dark {
                        GridTheme::light()
                    } else {
                        GridTheme::dark()
                    };
                    configure_style(ui.ctx(), &self.theme);
                }
                ui.label(
                    RichText::new(format!("{}%", (self.grid.zoom * 100.0).round() as i32))
                        .size(11.0)
                        .color(muted),
                );
            });
        });
    }

    fn toolbar(&mut self, ui: &mut Ui) {
        let active = self.model.selection.active;
        let style = self
            .model
            .style_of(self.model.sheet(), active.r, active.c)
            .clone();
        let can_undo = self.model.history.can_undo();
        let can_redo = self.model.history.can_redo();
        egui::ScrollArea::horizontal()
            .id_salt("toolbar-scroll")
            .scroll_bar_visibility(egui::scroll_area::ScrollBarVisibility::AlwaysHidden)
            .show(ui, |ui| {
                ui.horizontal_centered(|ui| {
                    if icon_button(
                        ui,
                        egui_phosphor::regular::ARROW_COUNTER_CLOCKWISE,
                        "撤销 (Ctrl+Z)",
                        false,
                        can_undo,
                    ) {
                        self.model.undo();
                    }
                    if icon_button(
                        ui,
                        egui_phosphor::regular::ARROW_CLOCKWISE,
                        "重做 (Ctrl+Y)",
                        false,
                        can_redo,
                    ) {
                        self.model.redo();
                    }
                    ui.separator();
                    if icon_button(
                        ui,
                        egui_phosphor::regular::TEXT_BOLDER,
                        "加粗 (Ctrl+B)",
                        style.bold(),
                        true,
                    ) {
                        self.toggle_inline(true, false, false, false);
                    }
                    if icon_button(
                        ui,
                        egui_phosphor::regular::TEXT_ITALIC,
                        "斜体 (Ctrl+I)",
                        style.italic(),
                        true,
                    ) {
                        self.toggle_inline(false, true, false, false);
                    }
                    if icon_button(
                        ui,
                        egui_phosphor::regular::TEXT_UNDERLINE,
                        "下划线 (Ctrl+U)",
                        style.underline(),
                        true,
                    ) {
                        self.toggle_inline(false, false, true, false);
                    }
                    if icon_button(
                        ui,
                        egui_phosphor::regular::TEXT_STRIKETHROUGH,
                        "删除线",
                        style.strike(),
                        true,
                    ) {
                        self.toggle_inline(false, false, false, true);
                    }
                    ui.separator();
                    let align = style.h_align.unwrap_or(HAlign::Left);
                    if icon_button(
                        ui,
                        egui_phosphor::regular::TEXT_ALIGN_LEFT,
                        "左对齐",
                        align == HAlign::Left,
                        true,
                    ) {
                        self.set_style(
                            StylePatch {
                                h_align: Some(HAlign::Left),
                                ..Default::default()
                            },
                            "左对齐",
                        );
                    }
                    if icon_button(
                        ui,
                        egui_phosphor::regular::TEXT_ALIGN_CENTER,
                        "居中",
                        align == HAlign::Center,
                        true,
                    ) {
                        self.set_style(
                            StylePatch {
                                h_align: Some(HAlign::Center),
                                ..Default::default()
                            },
                            "居中",
                        );
                    }
                    if icon_button(
                        ui,
                        egui_phosphor::regular::TEXT_ALIGN_RIGHT,
                        "右对齐",
                        align == HAlign::Right,
                        true,
                    ) {
                        self.set_style(
                            StylePatch {
                                h_align: Some(HAlign::Right),
                                ..Default::default()
                            },
                            "右对齐",
                        );
                    }
                    ui.separator();
                    let current_fmt = style.num_fmt.unwrap_or(NumberFormatId::General);
                    egui::ComboBox::from_id_salt("number-format")
                        .width(92.0)
                        .selected_text(
                            NUMBER_FORMATS
                                .iter()
                                .find(|(fmt, _)| *fmt == current_fmt)
                                .map(|(_, label)| *label)
                                .unwrap_or("常规"),
                        )
                        .show_ui(ui, |ui| {
                            for (fmt, label) in NUMBER_FORMATS {
                                if ui.selectable_label(current_fmt == *fmt, *label).clicked() {
                                    self.set_style(
                                        StylePatch {
                                            num_fmt: Some(*fmt),
                                            ..Default::default()
                                        },
                                        "设置数字格式",
                                    );
                                }
                            }
                        });
                    ui.separator();
                    egui::ComboBox::from_id_salt("font-size")
                        .width(58.0)
                        .selected_text(format!("{}", style.font_size()))
                        .show_ui(ui, |ui| {
                            for size in [10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 36] {
                                if ui
                                    .selectable_label(style.font_size() == size, size.to_string())
                                    .clicked()
                                {
                                    self.set_style(
                                        StylePatch {
                                            font_size: Some(size),
                                            ..Default::default()
                                        },
                                        "设置字号",
                                    );
                                }
                            }
                        });
                    ui.menu_button(
                        RichText::new("A").color(
                            style
                                .color
                                .as_deref()
                                .and_then(parse_hex_color)
                                .unwrap_or(self.theme.text),
                        ),
                        |ui| {
                            ui.set_min_width(164.0);
                            ui.label(
                                RichText::new("文字颜色")
                                    .size(11.0)
                                    .color(self.theme.header_text),
                            );
                            ui.horizontal_wrapped(|ui| {
                                for (label, hex) in TEXT_COLORS {
                                    let color = parse_hex_color(hex).unwrap_or(self.theme.text);
                                    if ui
                                        .add(
                                            egui::Button::new(
                                                RichText::new("■").size(18.0).color(color),
                                            )
                                            .frame(false),
                                        )
                                        .on_hover_text(*label)
                                        .clicked()
                                    {
                                        self.set_style(
                                            StylePatch {
                                                color: Some((*hex).to_owned()),
                                                ..Default::default()
                                            },
                                            "文字颜色",
                                        );
                                        ui.close();
                                    }
                                }
                            });
                            if ui.button("自动").clicked() {
                                self.set_style(
                                    StylePatch {
                                        color: Some(String::new()),
                                        ..Default::default()
                                    },
                                    "清除文字颜色",
                                );
                                ui.close();
                            }
                        },
                    );
                    ui.menu_button(
                        RichText::new("▨").color(
                            style
                                .bg
                                .as_deref()
                                .and_then(parse_hex_color)
                                .unwrap_or(self.theme.text),
                        ),
                        |ui| {
                            ui.set_min_width(164.0);
                            ui.label(
                                RichText::new("填充颜色")
                                    .size(11.0)
                                    .color(self.theme.header_text),
                            );
                            ui.horizontal_wrapped(|ui| {
                                for (label, hex) in FILL_COLORS {
                                    let color =
                                        parse_hex_color(hex).unwrap_or(self.theme.background);
                                    if ui
                                        .add(
                                            egui::Button::new(
                                                RichText::new("■").size(18.0).color(color),
                                            )
                                            .frame(false),
                                        )
                                        .on_hover_text(*label)
                                        .clicked()
                                    {
                                        self.set_style(
                                            StylePatch {
                                                bg: Some((*hex).to_owned()),
                                                ..Default::default()
                                            },
                                            "填充颜色",
                                        );
                                        ui.close();
                                    }
                                }
                            });
                            if ui.button("无填充").clicked() {
                                self.set_style(
                                    StylePatch {
                                        bg: Some(String::new()),
                                        ..Default::default()
                                    },
                                    "清除填充",
                                );
                                ui.close();
                            }
                        },
                    );
                    ui.menu_button("边框", |ui| {
                        ui.set_min_width(152.0);
                        for (label, mode) in [
                            ("全部边框", "all"),
                            ("外边框", "outer"),
                            ("无边框", "none"),
                            ("上边框", "top"),
                            ("下边框", "bottom"),
                            ("左边框", "left"),
                            ("右边框", "right"),
                        ] {
                            if ui.button(label).clicked() {
                                let sheet_id = self.model.active_sheet_id.clone();
                                let range = self.model.primary_range();
                                let color = if self.theme.dark {
                                    "#b3b3b3"
                                } else {
                                    "#666666"
                                };
                                self.model.apply_borders(&sheet_id, range, mode, color);
                                ui.close();
                            }
                        }
                    });
                    let v_align = style.v_align.unwrap_or(VAlign::Middle);
                    ui.menu_button("⤒", |ui| {
                        for (label, value) in [
                            ("顶端对齐", VAlign::Top),
                            ("垂直居中", VAlign::Middle),
                            ("底端对齐", VAlign::Bottom),
                        ] {
                            if ui.selectable_label(v_align == value, label).clicked() {
                                self.set_style(
                                    StylePatch {
                                        v_align: Some(value),
                                        ..Default::default()
                                    },
                                    "垂直对齐",
                                );
                                ui.close();
                            }
                        }
                    });
                    if icon_button(
                        ui,
                        egui_phosphor::regular::TEXT_ALIGN_JUSTIFY,
                        "自动换行",
                        style.wrap(),
                        true,
                    ) {
                        self.set_style(
                            StylePatch {
                                wrap: Some(!style.wrap()),
                                ..Default::default()
                            },
                            if style.wrap() {
                                "取消换行"
                            } else {
                                "自动换行"
                            },
                        );
                    }
                    ui.separator();
                    if icon_button(
                        ui,
                        egui_phosphor::regular::SELECTION_PLUS,
                        "合并单元格",
                        false,
                        true,
                    ) {
                        self.merge_cells();
                    }
                    ui.menu_button(egui_phosphor::regular::SNOWFLAKE, |ui| {
                        ui.set_min_width(176.0);
                        if ui.button("冻结至当前单元格").clicked() {
                            self.model.set_freeze(active.r, active.c);
                            self.notify(format!("已冻结到 {}", cell_label(active.r, active.c)));
                            ui.close();
                        }
                        if ui.button("冻结首行").clicked() {
                            self.model.set_freeze(1, 0);
                            ui.close();
                        }
                        if ui.button("冻结首列").clicked() {
                            self.model.set_freeze(0, 1);
                            ui.close();
                        }
                        ui.separator();
                        if ui.button("取消冻结").clicked() {
                            self.model.set_freeze(0, 0);
                            ui.close();
                        }
                    });
                    if icon_button(
                        ui,
                        egui_phosphor::regular::SORT_ASCENDING,
                        "升序排序",
                        false,
                        true,
                    ) {
                        let range = self.model.primary_range();
                        self.model.sort_range(range, active.c, true);
                    }
                    if icon_button(
                        ui,
                        egui_phosphor::regular::SORT_DESCENDING,
                        "降序排序",
                        false,
                        true,
                    ) {
                        let range = self.model.primary_range();
                        self.model.sort_range(range, active.c, false);
                    }
                    if icon_button(
                        ui,
                        egui_phosphor::regular::FUNNEL,
                        "筛选",
                        self.model.sheet().filter_range.is_some(),
                        true,
                    ) {
                        self.toggle_filter();
                    }
                    if icon_button(
                        ui,
                        egui_phosphor::regular::ARROWS_LEFT_RIGHT,
                        "区域对比（Ctrl 拖选两块同尺寸区域）",
                        false,
                        true,
                    ) {
                        self.compare_selections();
                    }
                    ui.menu_button("关联", |ui| {
                        ui.set_min_width(220.0);
                        if ui.button("用当前选区设置关联源").clicked() {
                            self.begin_link();
                            ui.close();
                        }
                        if self.link_draft.is_some() {
                            if ui.button("建立关联").clicked() {
                                self.confirm_link();
                                ui.close();
                            }
                            if ui.button("取消关联").clicked() {
                                self.link_draft = None;
                                ui.close();
                            }
                        }
                        ui.separator();
                        let links = self.model.workbook.links.clone();
                        let sheet_names: std::collections::HashMap<String, String> = self
                            .model
                            .workbook
                            .sheets
                            .iter()
                            .map(|sheet| (sheet.id.clone(), sheet.name.clone()))
                            .collect();
                        if links.is_empty() {
                            ui.label(RichText::new("暂无关联").size(11.0));
                        }
                        for link in links {
                            let sheet_name = |id: &str| {
                                sheet_names
                                    .get(id)
                                    .cloned()
                                    .unwrap_or_else(|| "?".to_owned())
                            };
                            let label = format!(
                                "{} {}:{} ↔ {} {}:{}",
                                sheet_name(&link.a.sheet_id),
                                cell_label(0, link.a.col),
                                link.a.r1 + 1,
                                sheet_name(&link.b.sheet_id),
                                cell_label(0, link.b.col),
                                link.b.r1 + 1
                            );
                            ui.horizontal(|ui| {
                                ui.label(RichText::new(label).size(11.0));
                                if ui.small_button("删除").clicked() {
                                    self.model.remove_link(&link.id);
                                    ui.close();
                                }
                            });
                        }
                    });
                    ui.separator();
                    if icon_button(
                        ui,
                        egui_phosphor::regular::MAGNIFYING_GLASS,
                        "查找替换 (Ctrl+F)",
                        false,
                        true,
                    ) {
                        self.open_find();
                    }
                    if icon_button(
                        ui,
                        egui_phosphor::regular::PAINT_BRUSH,
                        "格式刷：点击后拖选目标单元格",
                        self.format_painter.is_some(),
                        true,
                    ) {
                        self.toggle_format_painter();
                    }
                    if icon_button(ui, egui_phosphor::regular::ERASER, "清除格式", false, true)
                    {
                        let sheet_id = self.model.active_sheet_id.clone();
                        let range = self.model.primary_range();
                        self.model.clear_styles(&sheet_id, range);
                    }
                });
            });
    }

    fn formula_bar(&mut self, ui: &mut Ui) {
        let active = self.model.selection.active;
        let bg = if self.theme.dark {
            Color32::from_rgb(0x22, 0x22, 0x22)
        } else {
            Color32::from_rgb(0xf5, 0xf5, 0xf5)
        };
        let name_focused = ui.memory(|memory| memory.has_focus(egui::Id::new("name-box")));
        let mut name = if self.editing.is_some() || name_focused {
            self.name_box.clone()
        } else {
            self.model.primary_range().label()
        };
        let mut text = if let Some(edit) = &self.editing {
            edit.text.clone()
        } else {
            self.model.input_of(self.model.sheet(), active.r, active.c)
        };
        let escape = ui.input(|i| i.key_pressed(Key::Escape));
        let enter = ui.input(|i| i.key_pressed(Key::Enter) && !i.modifiers.alt);
        let mut name_entered = false;
        let mut commit_formula = false;
        let mut switch_to_formula = false;

        ui.horizontal_centered(|ui| {
            egui::Frame::NONE
                .fill(bg)
                .stroke(Stroke::new(1.0, self.theme.border))
                .inner_margin(Margin::symmetric(4, 2))
                .show(ui, |ui| {
                    ui.set_width(86.0);
                    let response = ui.add(
                        TextEdit::singleline(&mut name)
                            .id(egui::Id::new("name-box"))
                            .frame(egui::Frame::NONE)
                            .margin(Margin::symmetric(4, 1))
                            .font(FontId::new(12.0, FontFamily::Monospace)),
                    );
                    if response.lost_focus() && enter {
                        name_entered = true;
                    }
                    if response.has_focus() {
                        self.name_box = name.clone();
                    }
                });
            ui.label(RichText::new("fx").size(12.0).color(self.theme.header_text));
            egui::Frame::NONE
                .fill(bg)
                .stroke(Stroke::new(1.0, self.theme.border))
                .inner_margin(Margin::symmetric(6, 1))
                .show(ui, |ui| {
                    ui.set_width(ui.available_width());
                    let response = ui.add(
                        TextEdit::singleline(&mut text)
                            .id(egui::Id::new("formula-bar-editor"))
                            .frame(egui::Frame::NONE)
                            .margin(Margin::symmetric(2, 1))
                            .font(FontId::new(12.0, FontFamily::Monospace)),
                    );
                    if response.gained_focus() {
                        switch_to_formula = true;
                    }
                    if response.lost_focus()
                        && self
                            .editing
                            .as_ref()
                            .is_some_and(|edit| edit.focus == EditFocus::FormulaBar)
                    {
                        commit_formula = true;
                    }
                    if self.editing.as_ref().is_some_and(|edit| {
                        edit.focus == EditFocus::FormulaBar && edit.request_focus
                    }) {
                        response.request_focus();
                        if let Some(edit) = &mut self.editing {
                            edit.request_focus = false;
                            edit.focused = true;
                        }
                    }
                });
        });

        if name_entered {
            self.commit_edit(None);
            if let Some(range) = parse_range_label(&name) {
                self.model.select_range(range, false);
                self.name_box = range.label();
                let target = self.model.selection.active;
                self.grid.reveal(&mut self.model, target.r, target.c);
            } else {
                self.notify("名称框格式无效，请输入 A1 或 A1:B2");
                self.name_box = cell_label(active.r, active.c);
            }
        }

        if switch_to_formula && self.editing.is_none() {
            self.start_edit_with_focus(active, Some(text.clone()), EditFocus::FormulaBar);
        } else if switch_to_formula && let Some(edit) = &mut self.editing {
            edit.focus = EditFocus::FormulaBar;
            edit.request_focus = true;
        }

        if let Some(edit) = &mut self.editing
            && edit.focus == EditFocus::FormulaBar
        {
            if text != edit.text {
                edit.text = text;
            }
            if enter {
                commit_formula = true;
            }
        }
        if escape && self.editing.is_some() {
            self.cancel_edit();
            return;
        }
        if commit_formula {
            self.commit_edit(Some((1, 0)));
        }
        if !name_entered {
            self.name_box = name;
        }
        if let Some(edit) = &self.editing {
            self.name_box = cell_label(edit.pos.r, edit.pos.c);
            self.grid.reference_ranges = crate::core::references::parse_formula_refs(&edit.text);
        }
    }

    fn sheet_tabs(&mut self, ui: &mut Ui) {
        let sheets: Vec<(String, String, Option<String>)> = self
            .model
            .workbook
            .sheets
            .iter()
            .map(|sheet| (sheet.id.clone(), sheet.name.clone(), sheet.color.clone()))
            .collect();
        let active_id = self.model.active_sheet_id.clone();
        let mut tab_rects: Vec<(usize, egui::Rect)> = Vec::new();
        ui.horizontal_centered(|ui| {
            egui::ScrollArea::horizontal()
                .id_salt("sheet-tabs")
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        for (index, (id, name, color)) in sheets.into_iter().enumerate() {
                            let selected = id == active_id;
                            let text_color = if selected {
                                if self.theme.dark {
                                    Color32::from_rgb(0x11, 0x11, 0x11)
                                } else {
                                    Color32::from_rgb(0xfa, 0xfa, 0xfa)
                                }
                            } else {
                                color
                                    .as_deref()
                                    .and_then(parse_hex_color)
                                    .unwrap_or(self.theme.text)
                            };
                            let text = RichText::new(name.clone()).color(text_color);
                            let response = ui.selectable_label(selected, text);
                            let drag = ui.interact(
                                response.rect,
                                egui::Id::new(("sheet-tab-drag", index)),
                                egui::Sense::drag(),
                            );
                            if drag.drag_started() {
                                self.tab_drag = Some(index);
                            }
                            tab_rects.push((index, response.rect));
                            if response.clicked() && self.tab_drag.is_none() {
                                self.commit_edit(None);
                                self.model.set_active_sheet(&id);
                            }
                            if response.double_clicked() {
                                self.rename_sheet = Some((id.clone(), name.clone()));
                            }
                            response.context_menu(|ui| {
                                if ui.button("重命名工作表").clicked() {
                                    self.rename_sheet = Some((id.clone(), name.clone()));
                                    ui.close();
                                }
                                if ui.button("删除工作表").clicked() {
                                    self.confirm_delete_sheet = Some(id.clone());
                                    ui.close();
                                }
                                if ui.button("清除颜色").clicked() {
                                    self.model.set_sheet_color(&id, None);
                                    ui.close();
                                }
                                for (label, hex) in [
                                    ("深色", "#111111"),
                                    ("中灰", "#666666"),
                                    ("浅灰", "#999999"),
                                    ("边框灰", "#e5e5e5"),
                                ] {
                                    if ui.button(format!("颜色：{label}")).clicked() {
                                        self.model.set_sheet_color(&id, Some(hex.to_owned()));
                                        ui.close();
                                    }
                                }
                            });
                        }
                        if ui.button("+").on_hover_text("新增工作表").clicked() {
                            self.model.add_sheet();
                        }
                    });
                });
        });
        if let Some(from) = self.tab_drag
            && ui.input(|i| i.pointer.any_released())
        {
            let target = ui.input(|i| i.pointer.interact_pos()).and_then(|pos| {
                tab_rects
                    .iter()
                    .find(|(_, rect)| rect.contains(pos))
                    .map(|(index, _)| *index)
            });
            if let Some(to) = target {
                self.model.move_sheet(from, to);
            }
            self.tab_drag = None;
        }
    }

    fn relation_bar(&mut self, ui: &mut Ui) {
        let Some(draft) = self.link_draft.clone() else {
            return;
        };
        let sheet_name = self
            .model
            .get_sheet(&draft.sheet_id)
            .map(|sheet| sheet.name.clone())
            .unwrap_or_else(|| "?".to_owned());
        ui.horizontal_centered(|ui| {
            ui.label(
                RichText::new(format!(
                    "关联源：{} {}（第 {}–{} 行）—— 切换到目标工作表并选择目标列",
                    sheet_name,
                    cell_label(0, draft.col),
                    draft.r1 + 1,
                    draft.r2 + 1
                ))
                .size(11.0)
                .color(self.theme.text),
            );
            if ui.button("建立关联").clicked() {
                self.confirm_link();
            }
            if ui.button("取消").clicked() {
                self.link_draft = None;
            }
        });
    }

    fn status_bar(&mut self, ui: &mut Ui) {
        let stats = self.model.selection_stats();
        let active = self.model.selection.active;
        let range = self.model.primary_range();
        let large_doc =
            !self.model.autosave_suspended && self.model.total_cells() > AUTOSAVE_CELL_LIMIT;
        let save_text = if self.model.autosave_suspended {
            "压测模式：不自动保存".to_owned()
        } else if large_doc {
            "大文件：自动保存已暂停（Ctrl+S 手动保存）".to_owned()
        } else if self.save_error.is_some() {
            "保存失败（将自动重试）".to_owned()
        } else if self.model.doc_revision != self.last_saved_revision {
            "已修改".to_owned()
        } else {
            "已保存".to_owned()
        };
        ui.horizontal_centered(|ui| {
            ui.label(
                RichText::new(format!(
                    "{} · {} 个单元格 · 求和 {:.2} · 平均 {:.2} · 计数 {} · 最大 {:.2} · 最小 {:.2}",
                    range.label(),
                    stats.cells,
                    stats.sum,
                    stats.average,
                    stats.numeric,
                    if stats.numeric > 0 { stats.max } else { 0.0 },
                    if stats.numeric > 0 { stats.min } else { 0.0 }
                ))
                .size(11.0)
                .color(self.theme.header_text),
            );
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                ui.label(
                    RichText::new(save_text)
                        .size(11.0)
                        .color(self.theme.header_text),
                );
                ui.label(
                    RichText::new(format!("{}:{}", cell_label(active.r, active.c), ""))
                        .size(11.0)
                        .color(self.theme.header_text),
                );
            });
        });
    }
}

impl eframe::App for GridSheetApp {
    fn save(&mut self, storage: &mut dyn eframe::Storage) {
        storage.set_string(
            "theme",
            if self.theme.dark { "dark" } else { "light" }.to_owned(),
        );
    }

    fn on_exit(&mut self) {
        if !self.model.autosave_suspended && self.model.doc_revision != self.last_saved_revision {
            let _ = autosave::save(&self.model);
        }
    }

    fn ui(&mut self, ui: &mut Ui, _frame: &mut eframe::Frame) {
        self.handle_keyboard(ui.ctx());
        self.execute_pending_load();
        self.handle_dropped_files(ui.ctx());
        let panel_bg = if self.theme.dark {
            Color32::from_rgb(0x11, 0x11, 0x11)
        } else {
            Color32::from_rgb(0xfa, 0xfa, 0xfa)
        };
        let soft_bg = if self.theme.dark {
            Color32::from_rgb(0x1a, 0x1a, 0x1a)
        } else {
            Color32::from_rgb(0xff, 0xff, 0xff)
        };

        egui::Panel::top("header")
            .exact_size(56.0)
            .frame(
                egui::Frame::NONE
                    .fill(panel_bg)
                    .inner_margin(Margin::symmetric(12, 0)),
            )
            .show(ui, |ui| self.header(ui));
        egui::Panel::top("toolbar")
            .exact_size(48.0)
            .frame(
                egui::Frame::NONE
                    .fill(soft_bg)
                    .inner_margin(Margin::symmetric(12, 0)),
            )
            .show(ui, |ui| self.toolbar(ui));
        egui::Panel::top("formula")
            .exact_size(40.0)
            .frame(
                egui::Frame::NONE
                    .fill(panel_bg)
                    .inner_margin(Margin::symmetric(12, 0)),
            )
            .show(ui, |ui| self.formula_bar(ui));
        egui::Panel::bottom("status")
            .exact_size(31.0)
            .frame(
                egui::Frame::NONE
                    .fill(soft_bg)
                    .inner_margin(Margin::symmetric(12, 0)),
            )
            .show(ui, |ui| self.status_bar(ui));
        if self.link_draft.is_some() {
            egui::Panel::bottom("relation")
                .exact_size(30.0)
                .frame(
                    egui::Frame::NONE
                        .fill(soft_bg)
                        .inner_margin(Margin::symmetric(12, 0)),
                )
                .show(ui, |ui| self.relation_bar(ui));
        }
        egui::Panel::bottom("tabs")
            .exact_size(34.0)
            .frame(
                egui::Frame::NONE
                    .fill(panel_bg)
                    .inner_margin(Margin::symmetric(12, 0)),
            )
            .show(ui, |ui| self.sheet_tabs(ui));
        egui::CentralPanel::default()
            .frame(
                egui::Frame::NONE
                    .fill(self.theme.background)
                    .inner_margin(Margin::ZERO),
            )
            .show(ui, |ui| {
                let formula_editing = self
                    .editing
                    .as_ref()
                    .is_some_and(|edit| edit.text.trim_start().starts_with('='));
                let painting = self.format_painter.is_some();
                let action = self.grid.show(
                    ui,
                    &mut self.model,
                    &self.theme,
                    self.editing.is_some(),
                    formula_editing,
                    painting,
                );
                self.handle_grid_action(action);
                self.show_cell_editor(ui);
            });

        self.show_context_menu(ui.ctx());
        self.show_filter_menu(ui.ctx());
        self.show_find_dialog(ui.ctx());
        self.show_compare_dialog(ui.ctx());
        self.show_import_dialog(ui.ctx());
        self.show_sheet_dialogs(ui.ctx());
        if let Some(label) = &self.loading_label {
            egui::Area::new(egui::Id::new("loading-overlay"))
                .anchor(Align2::CENTER_CENTER, Vec2::ZERO)
                .order(egui::Order::Foreground)
                .show(ui.ctx(), |ui| {
                    egui::Frame::NONE
                        .fill(panel_bg)
                        .stroke(Stroke::new(1.0, self.theme.border))
                        .inner_margin(Margin::symmetric(24, 18))
                        .show(ui, |ui| {
                            ui.horizontal(|ui| {
                                ui.spinner();
                                ui.label(RichText::new(label).size(13.0).color(self.theme.text));
                            });
                        });
                });
        }
        if self.drag_hover {
            egui::Area::new(egui::Id::new("drag-overlay"))
                .anchor(Align2::CENTER_CENTER, Vec2::ZERO)
                .order(egui::Order::Foreground)
                .show(ui.ctx(), |ui| {
                    egui::Frame::NONE
                        .fill(panel_bg)
                        .stroke(Stroke::new(1.0, self.theme.border))
                        .inner_margin(Margin::symmetric(22, 16))
                        .show(ui, |ui| {
                            ui.label(
                                RichText::new("松开以导入 xlsx / CSV / .gridsheet.gz")
                                    .size(14.0)
                                    .color(self.theme.text),
                            );
                        });
                });
        }
        self.show_toast(ui.ctx());
        self.maybe_autosave();
    }
}

fn replace_occurrences(text: &str, query: &str, replacement: &str, case_sensitive: bool) -> String {
    if query.is_empty() {
        return text.to_owned();
    }
    let hay = if case_sensitive {
        text.to_owned()
    } else {
        text.to_lowercase()
    };
    let needle = if case_sensitive {
        query.to_owned()
    } else {
        query.to_lowercase()
    };
    if hay.len() != text.len() {
        // 少数 Unicode 字符转小写后字节长度会变化，退回区分大小写替换以保证安全。
        return text.replace(query, replacement);
    }
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    while let Some(found) = hay[last..].find(&needle) {
        let start = last + found;
        out.push_str(&text[last..start]);
        out.push_str(replacement);
        last = start + needle.len();
    }
    out.push_str(&text[last..]);
    out
}

fn char_to_byte(text: &str, char_index: usize) -> usize {
    text.char_indices()
        .nth(char_index)
        .map(|(byte, _)| byte)
        .unwrap_or(text.len())
}

fn icon_button(ui: &mut Ui, icon: &str, tooltip: &str, active: bool, enabled: bool) -> bool {
    let text = RichText::new(icon).size(16.0);
    let button = egui::Button::new(text).frame(false).selected(active);
    ui.add_enabled(enabled, button)
        .on_hover_text(tooltip)
        .clicked()
}

fn configure_style(ctx: &egui::Context, theme: &GridTheme) {
    let mut visuals = if theme.dark {
        egui::Visuals::dark()
    } else {
        egui::Visuals::light()
    };
    let panel = if theme.dark {
        Color32::from_rgb(0x11, 0x11, 0x11)
    } else {
        Color32::from_rgb(0xfa, 0xfa, 0xfa)
    };
    let soft = if theme.dark {
        Color32::from_rgb(0x1a, 0x1a, 0x1a)
    } else {
        Color32::from_rgb(0xff, 0xff, 0xff)
    };
    let hover = if theme.dark {
        Color32::from_rgb(0x2a, 0x2a, 0x2a)
    } else {
        Color32::from_rgb(0xeb, 0xeb, 0xeb)
    };
    visuals.panel_fill = panel;
    visuals.window_fill = soft;
    visuals.extreme_bg_color = soft;
    visuals.faint_bg_color = hover;
    visuals.override_text_color = Some(theme.text);
    visuals.selection.bg_fill = if theme.dark {
        Color32::from_rgb(0xfa, 0xfa, 0xfa)
    } else {
        Color32::from_rgb(0x11, 0x11, 0x11)
    };
    visuals.selection.stroke = Stroke::new(1.0, theme.text);
    visuals.widgets.noninteractive.bg_fill = panel;
    visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0, theme.border);
    visuals.widgets.inactive.bg_fill = soft;
    visuals.widgets.inactive.bg_stroke = Stroke::new(1.0, theme.border);
    visuals.widgets.inactive.fg_stroke = Stroke::new(1.0, theme.text);
    visuals.widgets.hovered.bg_fill = hover;
    visuals.widgets.hovered.bg_stroke = Stroke::new(1.0, theme.border);
    visuals.widgets.hovered.fg_stroke = Stroke::new(1.0, theme.text);
    visuals.widgets.active.bg_fill = hover;
    visuals.widgets.active.bg_stroke = Stroke::new(1.0, theme.selection_border);
    visuals.widgets.active.fg_stroke = Stroke::new(1.0, theme.text);
    visuals.window_corner_radius = CornerRadius::same(2);
    visuals.menu_corner_radius = CornerRadius::same(2);

    let theme_kind = if theme.dark {
        egui::Theme::Dark
    } else {
        egui::Theme::Light
    };
    let mut style = (*ctx.style_of(theme_kind)).clone();
    style.visuals = visuals;
    style.animation_time = 0.7;
    style.spacing.item_spacing = Vec2::new(6.0, 4.0);
    style.spacing.button_padding = Vec2::new(6.0, 3.0);
    ctx.set_style_of(theme_kind, style);
}

// Keep imports used by later milestones.
#[allow(dead_code)]
fn _unused(_: CellValue, _: VAlign, _: HashSet<Pos>, _: Pos, _: String) {
    let _ = parse_range_label("A1");
}
