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
use crate::core::model::{ClipboardData, EditorModel, SelectionStats};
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
    /// 状态栏统计缓存：(文档版本, 选区, 结果)。拖动时沿用旧值，避免逐帧扫描选区。
    stats_cache: Option<(u64, Range, SelectionStats)>,
    /// 「清空本地存档」的确认弹窗。
    confirm_clear_archive: bool,
    /// UI 自查用：`GRIDSHEET_SCREENSHOT=<路径>` 启动时，等布局稳定后把窗口存成 PNG。
    screenshot_path: Option<std::path::PathBuf>,
    screenshot_countdown: Option<u32>,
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
        let mut app = Self {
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
            stats_cache: None,
            confirm_clear_archive: false,
            screenshot_path: std::env::var_os("GRIDSHEET_SCREENSHOT").map(std::path::PathBuf::from),
            screenshot_countdown: None,
        };
        if app.screenshot_path.is_some() {
            app.screenshot_countdown = Some(45);
            // 截图模式可选打开一个弹窗，便于自查对话框样式：GRIDSHEET_SCREENSHOT_DIALOG=find
            match std::env::var("GRIDSHEET_SCREENSHOT_DIALOG").ok().as_deref() {
                Some("find") => app.find.open = true,
                Some("delete") => {
                    app.confirm_delete_sheet = Some(app.model.active_sheet_id.clone());
                }
                _ => {}
            }
        }
        app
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
                    let is_enter = matches!(
                        event,
                        egui::Event::Key {
                            key: Key::Enter,
                            pressed: true,
                            modifiers,
                            ..
                        } if !modifiers.alt
                    );
                    let is_tab = matches!(
                        event,
                        egui::Event::Key {
                            key: Key::Tab,
                            pressed: true,
                            ..
                        }
                    );
                    !(consume_enter && is_enter || consume_tab && is_tab)
                });
            });
        }

        let mut commit = false;
        let mut move_dir = None;
        let changed;
        // 编辑框沿用单元格字号、水平/垂直对齐，避免进入编辑时文字跳到左上角。
        let editor_style = self
            .editing
            .as_ref()
            .map(|edit| {
                self.model
                    .style_of(self.model.sheet(), edit.pos.r, edit.pos.c)
                    .clone()
            })
            .unwrap_or_default();
        let editor_font = crate::render::grid::grid_font(&editor_style, self.grid.zoom);
        let editor_h_align = match editor_style.h_align.unwrap_or(HAlign::Left) {
            HAlign::Left => Align::Min,
            HAlign::Center => Align::Center,
            HAlign::Right => Align::Max,
        };
        let editor_v_align = match editor_style.v_align.unwrap_or(VAlign::Middle) {
            VAlign::Top => Align::Min,
            VAlign::Middle => Align::Center,
            VAlign::Bottom => Align::Max,
        };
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
                    .margin(Margin::symmetric(6, 3))
                    .font(editor_font)
                    .horizontal_align(editor_h_align)
                    .vertical_align(editor_v_align)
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
        let theme = self.theme;
        let count_text = if self.find.matches.is_empty() {
            "无结果".to_owned()
        } else {
            format!("{} / {}", self.find.index + 1, self.find.matches.len())
        };
        egui::Window::new("find-dialog")
            .id(egui::Id::new("find-dialog"))
            .title_bar(false)
            .collapsible(false)
            .resizable(false)
            .frame(dialog_frame(&theme))
            .anchor(Align2::RIGHT_TOP, Vec2::new(-34.0, 96.0))
            .show(ctx, |ui| {
                ui.set_width(390.0);
                // 标题行（对齐 Web .find-head）
                ui.horizontal(|ui| {
                    ui.label(RichText::new("查找与替换").size(13.0).color(theme.text));
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        if ui
                            .add(
                                egui::Button::new(
                                    RichText::new(egui_phosphor::regular::X)
                                        .size(12.0)
                                        .color(theme.header_text),
                                )
                                .frame(false)
                                .min_size(Vec2::splat(22.0)),
                            )
                            .on_hover_text("关闭")
                            .clicked()
                        {
                            open = false;
                        }
                        ui.label(
                            RichText::new(count_text)
                                .size(11.0)
                                .color(theme.header_text),
                        );
                    });
                });
                ui.add_space(8.0);
                // 查找输入框（通栏 + 1px 边框）
                let mut query_response = None;
                egui::Frame::NONE
                    .fill(input_bg(&theme))
                    .stroke(Stroke::new(1.0, theme.border))
                    .corner_radius(CornerRadius::same(2))
                    .inner_margin(Margin::symmetric(8, 5))
                    .show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        query_response = Some(
                            ui.add(
                                TextEdit::singleline(&mut self.find.query)
                                    .id(egui::Id::new("find-query"))
                                    .hint_text("查找内容")
                                    .frame(egui::Frame::NONE)
                                    .margin(Margin::ZERO)
                                    .desired_width(f32::INFINITY),
                            ),
                        );
                    });
                if let Some(response) = query_response {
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
                }
                ui.add_space(6.0);
                egui::Frame::NONE
                    .fill(input_bg(&theme))
                    .stroke(Stroke::new(1.0, theme.border))
                    .corner_radius(CornerRadius::same(2))
                    .inner_margin(Margin::symmetric(8, 5))
                    .show(ui, |ui| {
                        ui.set_width(ui.available_width());
                        ui.add(
                            TextEdit::singleline(&mut self.find.replace)
                                .id(egui::Id::new("find-replace"))
                                .hint_text("替换为")
                                .frame(egui::Frame::NONE)
                                .margin(Margin::ZERO)
                                .desired_width(f32::INFINITY),
                        );
                    });
                ui.add_space(6.0);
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
        // 清空本地存档确认（对齐 Web「再次点击确认」的二次确认）
        if self.confirm_clear_archive {
            let mut open = true;
            egui::Window::new("清空本地存档")
                .collapsible(false)
                .resizable(false)
                .anchor(Align2::CENTER_CENTER, Vec2::ZERO)
                .open(&mut open)
                .show(ctx, |ui| {
                    ui.set_min_width(280.0);
                    ui.label(
                        RichText::new(
                            "将删除本地自动存档文件，当前文档仍保留在内存中。此操作不可撤销。",
                        )
                        .size(12.0)
                        .color(self.theme.text),
                    );
                    ui.add_space(10.0);
                    ui.horizontal(|ui| {
                        if ui.button("取消").clicked() {
                            self.confirm_clear_archive = false;
                        }
                        if ui.button("清空存档").clicked() {
                            match autosave::clear() {
                                Ok(()) => self.notify("本地存档已清理"),
                                Err(err) => self.notify(format!("清理失败：{err}")),
                            }
                            self.confirm_clear_archive = false;
                        }
                    });
                });
            if !open {
                self.confirm_clear_archive = false;
            }
        }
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
            let theme = self.theme;
            egui::Window::new("delete-sheet")
                .id(egui::Id::new("delete-sheet-dialog"))
                .title_bar(false)
                .collapsible(false)
                .resizable(false)
                .frame(dialog_frame(&theme))
                .anchor(Align2::CENTER_CENTER, Vec2::ZERO)
                .show(ctx, |ui| {
                    ui.set_width(300.0);
                    ui.horizontal(|ui| {
                        ui.label(RichText::new("删除工作表").size(13.0).color(theme.text));
                        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                            if ui
                                .add(
                                    egui::Button::new(
                                        RichText::new(egui_phosphor::regular::X)
                                            .size(12.0)
                                            .color(theme.header_text),
                                    )
                                    .frame(false)
                                    .min_size(Vec2::splat(22.0)),
                                )
                                .on_hover_text("关闭")
                                .clicked()
                            {
                                open = false;
                            }
                        });
                    });
                    ui.add_space(8.0);
                    ui.label(
                        RichText::new("确定删除当前工作表？此操作不可撤销。")
                            .size(12.0)
                            .color(theme.text),
                    );
                    ui.add_space(12.0);
                    ui.horizontal(|ui| {
                        ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                            if ui.add(primary_button(&theme, "删除")).clicked() {
                                confirm = true;
                            }
                            if ui.button("取消").clicked() {
                                open = false;
                            }
                        });
                    });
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
        let muted_2 = if self.theme.dark {
            Color32::from_rgb(0x80, 0x80, 0x80)
        } else {
            Color32::from_rgb(0x99, 0x99, 0x99)
        };
        ui.horizontal_centered(|ui| {
            ui.add_space(4.0);
            // 品牌：方块标记「格」+ 主标题「格子」+ 副标题 GRIDSHEET（对齐 Web 顶栏）
            let mark_text = if self.theme.dark {
                Color32::from_rgb(0x11, 0x11, 0x11)
            } else {
                Color32::from_rgb(0xfa, 0xfa, 0xfa)
            };
            // 品牌标记：固定 32×32 深色方块 + 居中的「格」（对齐 Web .brand-mark）
            let (mark_rect, _) = ui.allocate_exact_size(Vec2::splat(32.0), egui::Sense::hover());
            ui.painter()
                .rect_filled(mark_rect, CornerRadius::same(2), self.theme.text);
            let mark_galley = ui.painter().layout_no_wrap(
                "格".to_owned(),
                FontId::new(15.0, FontFamily::Proportional),
                mark_text,
            );
            let mark_pos = mark_rect.center() - mark_galley.size() / 2.0;
            ui.painter().galley(mark_pos, mark_galley, mark_text);
            ui.add_space(8.0);
            // 两行标题手工排版：整体在 32px 高度内垂直居中，避免 vertical 顶部起排导致偏上
            let title = ui.painter().layout_no_wrap(
                "格子".to_owned(),
                FontId::new(15.0, FontFamily::Proportional),
                self.theme.text,
            );
            let sub = ui.painter().layout_no_wrap(
                "GRIDSHEET".to_owned(),
                FontId::new(9.5, FontFamily::Proportional),
                muted_2,
            );
            let gap = 2.0;
            let block_w = title.size().x.max(sub.size().x);
            let block_h = title.size().y + gap + sub.size().y;
            let (brand_rect, _) =
                ui.allocate_exact_size(Vec2::new(block_w, 32.0), egui::Sense::hover());
            let top = brand_rect.center().y - block_h / 2.0;
            ui.painter().galley(
                egui::pos2(brand_rect.left(), top),
                title.clone(),
                self.theme.text,
            );
            ui.painter().galley(
                egui::pos2(brand_rect.left(), top + title.size().y + gap),
                sub,
                muted_2,
            );
            ui.add_space(16.0);
            let file_label = RichText::new(format!(
                "{} 文件 {}",
                egui_phosphor::regular::FILE,
                egui_phosphor::regular::CARET_DOWN
            ))
            .size(12.5);
            ui.menu_button(file_label, |ui| {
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
                ui.separator();
                if ui.button("立即保存到本地").clicked() {
                    self.save_now();
                    ui.close();
                }
                if ui.button("清空本地存档").clicked() {
                    self.confirm_clear_archive = true;
                    ui.close();
                }
            });
            ui.add_space(12.0);
            let sheet_name = self.model.sheet().name.clone();
            let active = self.model.selection.active;
            egui::Frame::NONE
                .fill(if self.theme.dark {
                    Color32::from_rgb(0x1a, 0x1a, 0x1a)
                } else {
                    Color32::from_rgb(0xff, 0xff, 0xff)
                })
                .stroke(Stroke::new(1.0, self.theme.border))
                .corner_radius(CornerRadius::same(2))
                .inner_margin(Margin::symmetric(8, 2))
                .show(ui, |ui| {
                    ui.label(
                        RichText::new(format!("{sheet_name}: {}", cell_label(active.r, active.c)))
                            .size(11.5)
                            .color(muted),
                    );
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
                let (dot, label) = self.save_pill(muted_2);
                panel_pill(ui, &self.theme, dot, label, muted);
            });
        });
    }

    /// UI 自查：`GRIDSHEET_SCREENSHOT=<png 路径>` 启动后等 45 帧（字体与布局稳定）截一张图。
    fn maybe_screenshot(&mut self, ctx: &egui::Context) {
        let Some(remaining) = self.screenshot_countdown else {
            return;
        };
        if remaining > 0 {
            self.screenshot_countdown = Some(remaining - 1);
            ctx.request_repaint();
            return;
        }
        self.screenshot_countdown = None;
        let Some(path) = self.screenshot_path.clone() else {
            return;
        };
        ctx.request_screenshot(move |image| {
            // 截图模式是给 UI 自查用的：存盘后直接退出，行为可预期。
            match save_screenshot_png(&path, &image) {
                Ok(()) => {
                    eprintln!("截图已保存：{}", path.display());
                    std::process::exit(0);
                }
                Err(err) => {
                    eprintln!("截图保存失败：{err}");
                    std::process::exit(3);
                }
            }
        });
    }

    /// 顶栏保存状态：返回圆点颜色与文案（对齐 Web 顶栏 save-pill）。
    fn save_pill(&self, muted_2: Color32) -> (Color32, &'static str) {
        let large_doc =
            !self.model.autosave_suspended && self.model.total_cells() > AUTOSAVE_CELL_LIMIT;
        if self.model.autosave_suspended {
            (muted_2, "压测模式：不自动保存")
        } else if large_doc {
            (muted_2, "大文件：自动保存已暂停")
        } else if self.save_error.is_some() {
            (self.theme.text, "保存失败")
        } else if self.model.doc_revision != self.last_saved_revision {
            (muted_2, "本地自动保存")
        } else {
            (self.theme.text, "已自动保存")
        }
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
                    // Web 工具栏组内间距 2–4px，比 egui 默认 6px 更紧凑
                    ui.spacing_mut().item_spacing.x = 4.0;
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
                    tb_divider(ui, &self.theme);
                    // 数字格式 / 字号（对齐 Web 工具栏第一组）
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
                    tb_divider(ui, &self.theme);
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
                    tb_divider(ui, &self.theme);
                    // 文字颜色 / 填充颜色（对齐 Web：紧跟在粗斜下删之后）
                    let text_color = style
                        .color
                        .as_deref()
                        .and_then(parse_hex_color)
                        .unwrap_or(self.theme.text);
                    let text_resp = ui
                        .menu_button(
                            RichText::new(egui_phosphor::regular::TEXT_T)
                                .size(15.0)
                                .color(text_color),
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
                        )
                        .response;
                    color_bar(ui, text_resp.rect, text_color, false);
                    let fill_hex = style.bg.as_deref().and_then(parse_hex_color);
                    let fill_color = fill_hex.unwrap_or(self.theme.text);
                    let fill_resp = ui
                        .menu_button(
                            RichText::new(egui_phosphor::regular::PAINT_BUCKET)
                                .size(15.0)
                                .color(fill_color),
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
                        )
                        .response;
                    color_bar(ui, fill_resp.rect, fill_color, fill_hex.is_none());
                    tb_divider(ui, &self.theme);
                    ui.menu_button(
                        RichText::new(format!("{} 边框", egui_phosphor::regular::SQUARE))
                            .size(12.0),
                        |ui| {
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
                        },
                    );
                    // 水平对齐（对齐 Web：属于边框 / 对齐 / 换行组）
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
                    let v_align = style.v_align.unwrap_or(VAlign::Middle);
                    ui.menu_button(
                        RichText::new(egui_phosphor::regular::ARROWS_VERTICAL).size(14.0),
                        |ui| {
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
                        },
                    );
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
                    tb_divider(ui, &self.theme);
                    // 合并 / 插入 / 删除（对齐 Web：图标 + 文字的三个下拉）
                    ui.menu_button(
                        RichText::new(format!("{} 合并", egui_phosphor::regular::SELECTION_PLUS))
                            .size(12.0),
                        |ui| {
                            ui.set_min_width(160.0);
                            if ui.button("合并单元格").clicked() {
                                self.merge_cells();
                                ui.close();
                            }
                            if ui.button("取消合并").clicked() {
                                self.unmerge_cells();
                                ui.close();
                            }
                        },
                    )
                    .response
                    .on_hover_text("合并单元格");
                    ui.menu_button(
                        RichText::new(format!("{} 插入", egui_phosphor::regular::ROWS)).size(12.0),
                        |ui| {
                            ui.set_min_width(180.0);
                            if ui.button("在上方插入行").clicked() {
                                let r = self.model.selection.active.r;
                                self.model.insert_rows(r, 1);
                                ui.close();
                            }
                            if ui.button("在下方插入行").clicked() {
                                let r = self.model.selection.active.r + 1;
                                self.model.insert_rows(r, 1);
                                ui.close();
                            }
                            ui.separator();
                            if ui.button("在左侧插入列").clicked() {
                                let c = self.model.selection.active.c;
                                self.model.insert_cols(c, 1);
                                ui.close();
                            }
                            if ui.button("在右侧插入列").clicked() {
                                let c = self.model.selection.active.c + 1;
                                self.model.insert_cols(c, 1);
                                ui.close();
                            }
                        },
                    )
                    .response
                    .on_hover_text("插入行 / 列");
                    ui.menu_button(
                        RichText::new(format!("{} 删除", egui_phosphor::regular::TRASH)).size(12.0),
                        |ui| {
                            ui.set_min_width(160.0);
                            if ui.button("删除选中行").clicked() {
                                let range = self.model.primary_range();
                                self.model.delete_rows(range.r1, range.r2 - range.r1 + 1);
                                ui.close();
                            }
                            if ui.button("删除选中列").clicked() {
                                let range = self.model.primary_range();
                                self.model.delete_cols(range.c1, range.c2 - range.c1 + 1);
                                ui.close();
                            }
                        },
                    )
                    .response
                    .on_hover_text("删除行 / 列");
                    ui.menu_button(
                        RichText::new(format!("{} 冻结", egui_phosphor::regular::SNOWFLAKE))
                            .size(12.0),
                        |ui| {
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
                        },
                    );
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
                    ui.menu_button(
                        RichText::new(format!("{} 关联", egui_phosphor::regular::LINK)).size(12.0),
                        |ui| {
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
                        },
                    );
                    tb_divider(ui, &self.theme);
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
        let mut insert_formula = false;

        ui.horizontal_centered(|ui| {
            egui::Frame::NONE
                .fill(bg)
                .stroke(Stroke::new(1.0, self.theme.border))
                .corner_radius(CornerRadius::same(2))
                .inner_margin(Margin::symmetric(6, 3))
                .show(ui, |ui| {
                    let response = ui.add_sized(
                        Vec2::new(104.0, 20.0),
                        TextEdit::singleline(&mut name)
                            .id(egui::Id::new("name-box"))
                            .frame(egui::Frame::NONE)
                            .margin(Margin::ZERO)
                            .font(FontId::new(12.0, FontFamily::Proportional)),
                    );
                    if response.lost_focus() && enter {
                        name_entered = true;
                    }
                    if response.has_focus() {
                        self.name_box = name.clone();
                    }
                });
            // fx 按钮：点击插入公式（对齐 Web 的可点击 fx）
            if ui
                .add(
                    egui::Button::new(RichText::new("fx").size(13.0).color(self.theme.header_text))
                        .frame(false)
                        .min_size(Vec2::new(24.0, 24.0)),
                )
                .on_hover_text("插入公式")
                .clicked()
            {
                insert_formula = true;
            }
            ui.add(egui::Separator::default().spacing(6.0).vertical());
            let response = ui.add_sized(
                Vec2::new(ui.available_width(), 22.0),
                TextEdit::singleline(&mut text)
                    .id(egui::Id::new("formula-bar-editor"))
                    .frame(egui::Frame::NONE)
                    .margin(Margin::ZERO)
                    .hint_text("输入内容，或以 = 开头使用公式，例如 =SUM(A1:A10)")
                    .font(FontId::new(13.0, FontFamily::Proportional)),
            );
            {
                {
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
                }
            }
            // 右侧提示文字（对齐 Web 的 formula-hint）
            let hint = if self.formula_suggest.is_some() {
                "↑↓ 选择 · Enter 插入 · Esc 关闭"
            } else if self.editing.is_some() {
                "Enter 确认 · Esc 取消"
            } else {
                "支持 =SUM(A1:A10) 等 Excel 公式"
            };
            ui.label(RichText::new(hint).size(11.0).color(if self.theme.dark {
                Color32::from_rgb(0x80, 0x80, 0x80)
            } else {
                Color32::from_rgb(0x99, 0x99, 0x99)
            }));
        });

        if insert_formula {
            if let Some(edit) = &mut self.editing {
                edit.text.push('=');
                edit.focus = EditFocus::FormulaBar;
                edit.request_focus = true;
            } else {
                let mut value = self.model.input_of(self.model.sheet(), active.r, active.c);
                value.push('=');
                self.start_edit_with_focus(active, Some(value), EditFocus::FormulaBar);
            }
        }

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
        let sheet_count = sheets.len();
        let active_id = self.model.active_sheet_id.clone();
        let mut tab_rects: Vec<(usize, egui::Rect)> = Vec::new();
        let muted = if self.theme.dark {
            Color32::from_rgb(0xb3, 0xb3, 0xb3)
        } else {
            Color32::from_rgb(0x66, 0x66, 0x66)
        };
        // 页签颜色循环（对齐 Web 的 TAB_COLORS）
        const TAB_COLORS: [&str; 6] = [
            "#111111", "#444444", "#666666", "#999999", "#cccccc", "#e5e5e5",
        ];
        ui.horizontal_centered(|ui| {
            egui::ScrollArea::horizontal()
                .id_salt("sheet-tabs")
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        ui.spacing_mut().item_spacing.x = 6.0;
                        for (index, (id, name, color)) in sheets.into_iter().enumerate() {
                            let selected = id == active_id;
                            let text_color = if selected {
                                self.theme.header_active_text
                            } else {
                                muted
                            };
                            let swatch_color = color
                                .as_deref()
                                .and_then(parse_hex_color)
                                .unwrap_or_else(|| {
                                    parse_hex_color(TAB_COLORS[index % TAB_COLORS.len()])
                                        .unwrap_or(muted)
                                });
                            // 颜色小方块：点击循环切换（对齐 Web 的 tab-color）
                            let (swatch_rect, swatch_resp) =
                                ui.allocate_exact_size(Vec2::splat(8.0), egui::Sense::click());
                            ui.painter().rect_filled(
                                swatch_rect,
                                CornerRadius::same(2),
                                swatch_color,
                            );
                            if swatch_resp.on_hover_text("工作表颜色").clicked() {
                                let next = TAB_COLORS[(index + 1) % TAB_COLORS.len()];
                                self.model.set_sheet_color(&id, Some(next.to_owned()));
                            }
                            // 整体自绘：色点 + 名称 + 关闭按钮在同一个 rect 内，
                            // 这样选中背景才能把色点一起包住（Web 行为），未选中时 hover 才显示背景。
                            let name_galley = ui.painter().layout_no_wrap(
                                name.clone(),
                                FontId::new(12.0, FontFamily::Proportional),
                                text_color,
                            );
                            let pad_x = 9.0;
                            let dot_size = 8.0;
                            let dot_gap = 7.0;
                            let close_slot = if sheet_count > 1 { 16.0 } else { 0.0 };
                            let width = pad_x
                                + dot_size
                                + dot_gap
                                + name_galley.size().x
                                + close_slot
                                + pad_x;
                            let (rect, response) = ui.allocate_exact_size(
                                Vec2::new(width, 28.0),
                                egui::Sense::click_and_drag(),
                            );
                            let hovered = response.hovered();
                            if selected || hovered {
                                let fill = if selected {
                                    self.theme.header_active_bg
                                } else if self.theme.dark {
                                    Color32::from_rgb(0x22, 0x22, 0x22)
                                } else {
                                    Color32::from_rgb(0xf5, 0xf5, 0xf5)
                                };
                                ui.painter().rect_filled(rect, CornerRadius::same(2), fill);
                            }
                            if selected {
                                ui.painter().rect_stroke(
                                    rect,
                                    CornerRadius::same(2),
                                    Stroke::new(1.0, self.theme.border),
                                    egui::StrokeKind::Inside,
                                );
                            }
                            let dot_rect = egui::Rect::from_min_size(
                                egui::pos2(rect.left() + pad_x, rect.center().y - dot_size / 2.0),
                                Vec2::splat(dot_size),
                            );
                            ui.painter()
                                .rect_filled(dot_rect, CornerRadius::same(2), swatch_color);
                            ui.painter().galley(
                                egui::pos2(
                                    dot_rect.right() + dot_gap,
                                    rect.center().y - name_galley.size().y / 2.0,
                                ),
                                name_galley,
                                text_color,
                            );
                            // 色点：点击循环切换颜色，独立命中，不触发切换工作表
                            let dot_resp = ui
                                .interact(
                                    dot_rect,
                                    egui::Id::new(("sheet-tab-dot", index)),
                                    egui::Sense::click(),
                                )
                                .on_hover_text("工作表颜色");
                            let mut color_clicked = false;
                            if dot_resp.clicked() {
                                color_clicked = true;
                                let next = TAB_COLORS[(index + 1) % TAB_COLORS.len()];
                                self.model.set_sheet_color(&id, Some(next.to_owned()));
                            }
                            // 关闭按钮：hover 或选中时才画（对齐 Web 的 .tab-close）
                            let mut close_clicked = false;
                            if sheet_count > 1 && (hovered || selected) {
                                let x_rect = egui::Rect::from_min_size(
                                    egui::pos2(rect.right() - pad_x - 12.0, rect.center().y - 7.0),
                                    Vec2::splat(14.0),
                                );
                                let close_resp = ui
                                    .interact(
                                        x_rect,
                                        egui::Id::new(("sheet-tab-close", index)),
                                        egui::Sense::click(),
                                    )
                                    .on_hover_text("删除工作表");
                                let glyph_color = if close_resp.hovered() {
                                    self.theme.text
                                } else {
                                    muted
                                };
                                ui.painter().text(
                                    x_rect.center(),
                                    Align2::CENTER_CENTER,
                                    egui_phosphor::regular::X,
                                    FontId::new(11.0, FontFamily::Proportional),
                                    glyph_color,
                                );
                                if close_resp.clicked() {
                                    close_clicked = true;
                                    self.confirm_delete_sheet = Some(id.clone());
                                }
                            }
                            tab_rects.push((index, rect));
                            if response.clicked()
                                && !color_clicked
                                && !close_clicked
                                && self.tab_drag.is_none()
                            {
                                self.commit_edit(None);
                                self.model.set_active_sheet(&id);
                            }
                            if response.double_clicked() {
                                self.rename_sheet = Some((id.clone(), name.clone()));
                            }
                            if response.drag_started() {
                                self.tab_drag = Some(index);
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
                        let add = ui.add(
                            egui::Button::new(RichText::new("+").size(14.0).color(muted))
                                .fill(Color32::TRANSPARENT)
                                .stroke(Stroke::new(1.0, self.theme.border))
                                .corner_radius(CornerRadius::same(2))
                                .min_size(Vec2::new(24.0, 24.0))
                                .frame(true),
                        );
                        if add.on_hover_text("新增工作表").clicked() {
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
        let active = self.model.selection.active;
        let range = self.model.primary_range();
        let doc_revision = self.model.doc_revision;
        let pointer_down = ui.input(|i| i.pointer.any_down());
        // 选区统计要扫描整个区域，拖动时逐帧重算会明显掉帧：
        // 文档与选区都没变就直接复用缓存；拖动中即使选区在变，也先沿用旧数值，松手后再刷新。
        let stats = match self.stats_cache {
            Some((rev, cached_range, cached)) if rev == doc_revision && cached_range == range => {
                cached
            }
            _ if pointer_down => self.stats_cache.map_or_else(
                || {
                    let stats = self.model.selection_stats();
                    self.stats_cache = Some((doc_revision, range, stats));
                    stats
                },
                |(_, _, cached)| cached,
            ),
            _ => {
                let stats = self.model.selection_stats();
                self.stats_cache = Some((doc_revision, range, stats));
                stats
            }
        };
        // 保存状态已移到顶栏 pill；状态栏只保留选区与统计（对齐 Web 的 StatusBar）。
        let muted = self.theme.header_text;
        let muted_2 = if self.theme.dark {
            Color32::from_rgb(0x80, 0x80, 0x80)
        } else {
            Color32::from_rgb(0x99, 0x99, 0x99)
        };
        let stats_text = if stats.numeric > 0 {
            if stats.numeric > 1 {
                format!(
                    "求和 {}    平均值 {}    数值个数 {}    最小 {} · 最大 {}",
                    format_stat(stats.sum),
                    format_stat(stats.average),
                    stats.numeric,
                    format_stat(stats.min),
                    format_stat(stats.max)
                )
            } else {
                format!(
                    "求和 {}    平均值 {}    数值个数 {}",
                    format_stat(stats.sum),
                    format_stat(stats.average),
                    stats.numeric
                )
            }
        } else if stats.filled > 0 {
            format!("非空单元格 {}", stats.filled)
        } else {
            "就绪".to_owned()
        };
        ui.horizontal_centered(|ui| {
            ui.label(
                RichText::new(cell_label(active.r, active.c))
                    .size(11.5)
                    .color(self.theme.text),
            );
            if range.r1 != range.r2 || range.c1 != range.c2 {
                ui.label(RichText::new(range.label()).size(11.5).color(muted_2));
            }
            ui.add_space(6.0);
            ui.label(RichText::new(stats_text).size(11.5).color(muted));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                // 缩放控件：− 100% +（对齐 Web 状态栏）
                // 缩放控件自绘：父级是 right_to_left 布局，用绝对坐标画才能保证「− 100% +」顺序
                let (zoom_rect, _) =
                    ui.allocate_exact_size(Vec2::new(88.0, 24.0), egui::Sense::hover());
                ui.painter().rect_filled(
                    zoom_rect,
                    CornerRadius::same(2),
                    if self.theme.dark {
                        Color32::from_rgb(0x1a, 0x1a, 0x1a)
                    } else {
                        Color32::from_rgb(0xff, 0xff, 0xff)
                    },
                );
                ui.painter().rect_stroke(
                    zoom_rect,
                    CornerRadius::same(2),
                    Stroke::new(1.0, self.theme.border),
                    egui::StrokeKind::Inside,
                );
                let minus_rect = egui::Rect::from_min_size(
                    zoom_rect.min + Vec2::new(2.0, 2.0),
                    Vec2::new(22.0, 20.0),
                );
                let plus_rect = egui::Rect::from_min_size(
                    egui::pos2(zoom_rect.right() - 24.0, zoom_rect.top() + 2.0),
                    Vec2::new(22.0, 20.0),
                );
                let label_rect =
                    egui::Rect::from_min_max(minus_rect.right_top(), plus_rect.left_bottom());
                let minus_resp = ui.interact(
                    minus_rect,
                    egui::Id::new("zoom-minus"),
                    egui::Sense::click(),
                );
                let plus_resp =
                    ui.interact(plus_rect, egui::Id::new("zoom-plus"), egui::Sense::click());
                let label_resp = ui.interact(
                    label_rect,
                    egui::Id::new("zoom-reset"),
                    egui::Sense::click(),
                );
                let hovered_rect = if minus_resp.hovered() {
                    Some(minus_rect)
                } else if plus_resp.hovered() {
                    Some(plus_rect)
                } else if label_resp.hovered() {
                    Some(label_rect)
                } else {
                    None
                };
                if let Some(hovered_rect) = hovered_rect {
                    ui.painter().rect_filled(
                        hovered_rect,
                        CornerRadius::same(2),
                        ui.visuals().widgets.hovered.bg_fill,
                    );
                }
                ui.painter().text(
                    minus_rect.center(),
                    Align2::CENTER_CENTER,
                    "−",
                    FontId::new(13.0, FontFamily::Proportional),
                    self.theme.text,
                );
                ui.painter().text(
                    plus_rect.center(),
                    Align2::CENTER_CENTER,
                    "+",
                    FontId::new(13.0, FontFamily::Proportional),
                    self.theme.text,
                );
                ui.painter().text(
                    label_rect.center(),
                    Align2::CENTER_CENTER,
                    format!("{}%", (self.grid.zoom * 100.0).round() as i32),
                    FontId::new(11.0, FontFamily::Proportional),
                    self.theme.text,
                );
                if minus_resp.on_hover_text("缩小").clicked() {
                    self.grid.zoom = clamp(self.grid.zoom - 0.1, 0.5, 2.0);
                }
                if plus_resp.on_hover_text("放大").clicked() {
                    self.grid.zoom = clamp(self.grid.zoom + 0.1, 0.5, 2.0);
                }
                if label_resp.on_hover_text("恢复 100%").clicked() {
                    self.grid.zoom = 1.0;
                }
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

    fn on_exit(&mut self, _gl: Option<&eframe::glow::Context>) {
        if !self.model.autosave_suspended && self.model.doc_revision != self.last_saved_revision {
            let _ = autosave::save(&self.model);
        }
    }

    fn ui(&mut self, ui: &mut Ui, _frame: &mut eframe::Frame) {
        if self.screenshot_countdown == Some(45) {
            // 截图模式下把窗口撑大一点，方便审视布局细节。
            ui.ctx()
                .send_viewport_cmd(egui::ViewportCommand::InnerSize(Vec2::new(1400.0, 900.0)));
        }
        self.maybe_screenshot(ui.ctx());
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
            .exact_size(60.0)
            .frame(
                egui::Frame::NONE
                    .fill(panel_bg)
                    .inner_margin(Margin::symmetric(16, 0)),
            )
            .show(ui, |ui| self.header(ui));
        egui::Panel::top("toolbar")
            .exact_size(48.0)
            .frame(
                egui::Frame::NONE
                    .fill(soft_bg)
                    .inner_margin(Margin::symmetric(16, 0)),
            )
            .show(ui, |ui| self.toolbar(ui));
        egui::Panel::top("formula")
            .exact_size(40.0)
            .frame(
                egui::Frame::NONE
                    .fill(panel_bg)
                    .inner_margin(Margin::symmetric(16, 0)),
            )
            .show(ui, |ui| self.formula_bar(ui));
        egui::Panel::bottom("status")
            .exact_size(34.0)
            .frame(
                egui::Frame::NONE
                    .fill(soft_bg)
                    .inner_margin(Margin::symmetric(16, 0)),
            )
            .show(ui, |ui| self.status_bar(ui));
        if self.link_draft.is_some() {
            egui::Panel::bottom("relation")
                .exact_size(30.0)
                .frame(
                    egui::Frame::NONE
                        .fill(soft_bg)
                        .inner_margin(Margin::symmetric(16, 0)),
                )
                .show(ui, |ui| self.relation_bar(ui));
        }
        egui::Panel::bottom("tabs")
            .exact_size(42.0)
            .frame(
                egui::Frame::NONE
                    .fill(panel_bg)
                    .inner_margin(Margin::symmetric(16, 0)),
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

/// 把 efraem 截到的 ColorImage 写成 PNG（UI 自查用，不参与业务逻辑）。
fn save_screenshot_png(path: &std::path::Path, image: &egui::ColorImage) -> anyhow::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let [width, height] = image.size();
    let file = std::fs::File::create(path)?;
    let mut encoder = png::Encoder::new(std::io::BufWriter::new(file), width as u32, height as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header()?;
    let mut data = Vec::with_capacity(width * height * 4);
    for pixel in image.pixels() {
        data.extend_from_slice(&[pixel.r(), pixel.g(), pixel.b(), pixel.a()]);
    }
    writer.write_image_data(&data)?;
    Ok(())
}

/// 状态栏数字格式（对齐 Web 的 Intl.NumberFormat：千分位、最多 4 位小数、极端值科学计数）。
fn format_stat(value: f64) -> String {
    if !value.is_finite() {
        return "—".to_owned();
    }
    let abs = value.abs();
    if abs != 0.0 && !(1.0e-4..1.0e12).contains(&abs) {
        return format!("{value:.3e}");
    }
    let mut text = format!("{value:.4}");
    if text.contains('.') {
        text = text.trim_end_matches('0').trim_end_matches('.').to_owned();
    }
    let (sign, rest) = match text.strip_prefix('-') {
        Some(rest) => ("-", rest),
        None => ("", text.as_str()),
    };
    let (int_part, frac) = match rest.split_once('.') {
        Some((int_part, frac)) => (int_part, Some(frac)),
        None => (rest, None),
    };
    let digits = int_part.chars().count();
    let mut grouped = String::new();
    for (index, ch) in int_part.chars().enumerate() {
        if index > 0 && (digits - index) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(ch);
    }
    let mut out = format!("{sign}{grouped}");
    if let Some(frac) = frac {
        out.push('.');
        out.push_str(frac);
    }
    out
}

/// Web 风格主按钮：深底浅字（对应 .btn.primary）。
fn primary_button(theme: &GridTheme, text: &str) -> egui::Button<'static> {
    let fg = if theme.dark {
        Color32::from_rgb(0x11, 0x11, 0x11)
    } else {
        Color32::from_rgb(0xfa, 0xfa, 0xfa)
    };
    egui::Button::new(RichText::new(text.to_owned()).size(12.0).color(fg))
        .fill(theme.text)
        .stroke(Stroke::NONE)
        .min_size(Vec2::new(56.0, 26.0))
}

/// 弹窗外框：白底 + 1px 边框 + 无阴影（对齐 Web 的 .find-dialog / .menu-panel）。
fn dialog_frame(theme: &GridTheme) -> egui::Frame {
    egui::Frame::NONE
        .fill(if theme.dark {
            Color32::from_rgb(0x1a, 0x1a, 0x1a)
        } else {
            Color32::from_rgb(0xff, 0xff, 0xff)
        })
        .stroke(Stroke::new(1.0, theme.border))
        .corner_radius(CornerRadius::same(2))
        .inner_margin(Margin::symmetric(14, 12))
}

/// 输入框底色（对应 Web 的 --panel-bg-soft）。
fn input_bg(theme: &GridTheme) -> Color32 {
    if theme.dark {
        Color32::from_rgb(0x22, 0x22, 0x22)
    } else {
        Color32::from_rgb(0xf5, 0xf5, 0xf5)
    }
}

/// 顶栏 pill：圆点 + 文案（对齐 Web 的 save-pill / privacy-badge 视觉）。
fn panel_pill(ui: &mut Ui, theme: &GridTheme, dot: Color32, text: &str, text_color: Color32) {
    egui::Frame::NONE
        .fill(if theme.dark {
            Color32::from_rgb(0x1a, 0x1a, 0x1a)
        } else {
            Color32::from_rgb(0xff, 0xff, 0xff)
        })
        .stroke(Stroke::new(1.0, theme.border))
        .corner_radius(CornerRadius::same(2))
        .inner_margin(Margin::symmetric(9, 4))
        .show(ui, |ui| {
            ui.horizontal(|ui| {
                let (rect, _) = ui.allocate_exact_size(Vec2::splat(6.0), egui::Sense::hover());
                ui.painter().circle_filled(rect.center(), 3.0, dot);
                ui.label(RichText::new(text).size(11.5).color(text_color));
            });
        });
}

/// 工具栏颜色按钮底部的 3px 色条（对齐 Web 的 .color-bar）。
fn color_bar(ui: &Ui, rect: egui::Rect, color: Color32, empty: bool) {
    let bar = egui::Rect::from_min_size(
        egui::pos2(rect.left() + 6.0, rect.bottom() - 4.0),
        Vec2::new((rect.width() - 12.0).max(4.0), 3.0),
    );
    if empty {
        ui.painter().rect_stroke(
            bar,
            CornerRadius::same(2),
            Stroke::new(1.0, color),
            egui::StrokeKind::Inside,
        );
    } else {
        ui.painter().rect_filled(bar, CornerRadius::same(2), color);
    }
}

/// 工具栏分组分隔线：1px × 20px（对齐 Web 的 .tb-divider）。
fn tb_divider(ui: &mut Ui, theme: &GridTheme) {
    ui.add_space(4.0);
    let (rect, _) = ui.allocate_exact_size(Vec2::new(1.0, 20.0), egui::Sense::hover());
    ui.painter()
        .rect_filled(rect, CornerRadius::ZERO, theme.border);
    ui.add_space(4.0);
}

/// 工具栏图标按钮：自绘 28×28 命中区，悬停/激活时画浅灰背景，
/// 与 Web `.tb-btn` 一致。`Button::frame(false)` 在 egui 里完全没有悬停反馈，
/// 会让人误以为按钮点了没反应。
fn icon_button(ui: &mut Ui, icon: &str, tooltip: &str, active: bool, enabled: bool) -> bool {
    let sense = if enabled {
        egui::Sense::click()
    } else {
        egui::Sense::hover()
    };
    let (rect, response) = ui.allocate_exact_size(Vec2::splat(28.0), sense);
    let hovered = enabled && response.hovered();
    if active || hovered {
        ui.painter().rect_filled(
            rect,
            CornerRadius::same(2),
            ui.visuals().widgets.hovered.bg_fill,
        );
    }
    let color = if enabled {
        ui.visuals().text_color()
    } else {
        ui.visuals().weak_text_color()
    };
    ui.painter().text(
        rect.center(),
        Align2::CENTER_CENTER,
        icon,
        FontId::new(16.0, FontFamily::Proportional),
        color,
    );
    let response = response.on_hover_text(tooltip);
    enabled && response.clicked()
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
    // 弹窗与菜单统一为「1px 边框 + 无阴影」的 Web 卡片风格
    visuals.window_stroke = Stroke::new(1.0, theme.border);
    visuals.window_shadow = egui::epaint::Shadow::NONE;
    visuals.popup_shadow = egui::epaint::Shadow::NONE;
    visuals.widgets.noninteractive.corner_radius = CornerRadius::same(2);
    visuals.widgets.inactive.corner_radius = CornerRadius::same(2);
    visuals.widgets.hovered.corner_radius = CornerRadius::same(2);
    visuals.widgets.active.corner_radius = CornerRadius::same(2);

    let theme_kind = if theme.dark {
        egui::Theme::Dark
    } else {
        egui::Theme::Light
    };
    let mut style = (*ctx.style_of(theme_kind)).clone();
    style.visuals = visuals;
    style.animation_time = 0.7;
    style.spacing.item_spacing = Vec2::new(6.0, 4.0);
    style.spacing.button_padding = Vec2::new(8.0, 4.0);
    style.spacing.window_margin = Margin::symmetric(14, 12);
    style.spacing.menu_margin = Margin::symmetric(5, 5);
    style.spacing.interact_size.y = 26.0;
    // 字号档位向 Web 靠拢（正文 12.5 / 次要 11 / 标题 15）
    style.text_styles = [
        (
            egui::TextStyle::Heading,
            FontId::new(13.5, FontFamily::Proportional),
        ),
        (
            egui::TextStyle::Body,
            FontId::new(12.5, FontFamily::Proportional),
        ),
        (
            egui::TextStyle::Button,
            FontId::new(12.5, FontFamily::Proportional),
        ),
        (
            egui::TextStyle::Small,
            FontId::new(10.5, FontFamily::Proportional),
        ),
        (
            egui::TextStyle::Monospace,
            FontId::new(12.0, FontFamily::Monospace),
        ),
    ]
    .into();
    ctx.set_style_of(theme_kind, style);
}

// Keep imports used by later milestones.
#[allow(dead_code)]
fn _unused(_: CellValue, _: VAlign, _: HashSet<Pos>, _: Pos, _: String) {
    let _ = parse_range_label("A1");
}
