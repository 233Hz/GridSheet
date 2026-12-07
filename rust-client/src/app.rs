#![allow(deprecated)]

use std::collections::HashSet;
use std::time::{Duration, Instant};

use eframe::egui::{
    self, Align, Align2, Color32, CornerRadius, FontFamily, FontId, Key, Layout, Margin, RichText,
    Stroke, TextEdit, Ui, Vec2,
};

use crate::core::benchmark::create_benchmark_workbook;
use crate::core::clipboard::{capture_range, parse_delimited, range_to_html, range_to_tsv};
use crate::core::format::parse_input;
use crate::core::model::{ClipboardData, EditorModel};
use crate::core::sample::create_sample_workbook;
use crate::core::types::{
    Cell, CellValue, HAlign, MAX_COLS, MAX_ROWS, NumberFormatId, Pos, Range, StylePatch, VAlign,
    cell_label, clamp, merge_style, parse_range_label,
};
use crate::core::workbook::Workbook;
use crate::io::{autosave, csv, xlsx};
use crate::render::grid::{GridAction, GridState};
use crate::render::theme::{GridTheme, parse_hex_color};
use crate::ui::fonts::install_fonts;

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

struct EditState {
    pos: Pos,
    text: String,
    request_focus: bool,
    focused: bool,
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
    name_box: String,
}

impl GridSheetApp {
    pub fn new(cc: &eframe::CreationContext<'_>) -> Self {
        install_fonts(&cc.egui_ctx);
        let theme = GridTheme::light();
        configure_style(&cc.egui_ctx, &theme);
        let (workbook, active_index) = autosave::load()
            .map(|(workbook, index)| (workbook, Some(index)))
            .unwrap_or_else(|| (create_sample_workbook(), None));
        let mut model = EditorModel::new(Some(workbook));
        if let Some(index) = active_index {
            if let Some(sheet) = model.workbook.sheets.get(index) {
                let id = sheet.id.clone();
                model.set_active_sheet(&id);
            }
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
            name_box,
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
        self.name_box = cell_label(0, 0);
    }

    fn save_now(&mut self) {
        match autosave::save(&self.model) {
            Ok(()) => {
                self.last_saved_revision = self.model.doc_revision;
                self.notify("已保存到本地");
            }
            Err(err) => {
                self.notify(format!("保存失败：{err}"));
            }
        }
    }

    fn maybe_autosave(&mut self) {
        if self.model.autosave_suspended {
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
            }
            Err(err) => {
                self.notify(format!("自动保存失败：{err}"));
            }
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

    fn load_benchmark(&mut self) {
        self.replace_workbook(create_benchmark_workbook(200_000), true);
        self.notify("已生成 20 万行压测数据");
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
        let pos = self.model.normalize_pos(pos.r, pos.c);
        let text = seed.unwrap_or_else(|| self.model.input_of(self.model.sheet(), pos.r, pos.c));
        self.grid.editing_cell = Some(pos);
        self.editing = Some(EditState {
            pos,
            text,
            request_focus: true,
            focused: false,
        });
        self.name_box = cell_label(pos.r, pos.c);
    }

    fn commit_edit(&mut self, move_dir: Option<(i32, i32)>) {
        let Some(edit) = self.editing.take() else {
            return;
        };
        self.grid.editing_cell = None;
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
        self.notify(if cut {
            "已剪切到剪贴板"
        } else {
            "已复制到剪贴板"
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
        let mut drafts = Vec::new();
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
                drafts.push(crate::core::model::CellDraft {
                    r,
                    c,
                    cell: cell.clone(),
                });
            }
        }
        if drafts.is_empty() {
            return;
        }
        self.model.write_cells(&sheet_id, drafts, "粘贴");
        self.model.cut_range = None;
        self.model
            .select_range(Range::new(active.r, active.c, max_r, max_c), false);
        self.notify("已粘贴");
    }

    fn clear_selection(&mut self, keep_style: bool) {
        let sheet_id = self.model.active_sheet_id.clone();
        let range = self.model.primary_range();
        self.model.clear_range(&sheet_id, range, keep_style);
    }

    fn fill_down(&mut self) {
        let range = self.model.primary_range();
        if range.r2 <= range.r1 {
            self.notify("请先选中包含源单元格的区域");
            return;
        }
        let sheet_id = self.model.active_sheet_id.clone();
        let mut drafts = Vec::new();
        for c in range.c1..=range.c2 {
            let source = self.model.sheet().get(range.r1, c).cloned();
            for r in range.r1 + 1..=range.r2 {
                drafts.push(crate::core::model::CellDraft {
                    r,
                    c,
                    cell: source.clone(),
                });
            }
        }
        self.model.write_cells(&sheet_id, drafts, "向下填充");
    }

    fn fill_right(&mut self) {
        let range = self.model.primary_range();
        if range.c2 <= range.c1 {
            self.notify("请先选中包含源单元格的区域");
            return;
        }
        let sheet_id = self.model.active_sheet_id.clone();
        let mut drafts = Vec::new();
        for r in range.r1..=range.r2 {
            let source = self.model.sheet().get(r, range.c1).cloned();
            for c in range.c1 + 1..=range.c2 {
                drafts.push(crate::core::model::CellDraft {
                    r,
                    c,
                    cell: source.clone(),
                });
            }
        }
        self.model.write_cells(&sheet_id, drafts, "向右填充");
    }

    fn handle_keyboard(&mut self, ctx: &egui::Context) {
        if self.editing.is_some() || ctx.egui_wants_keyboard_input() {
            if ctx.input(|i| i.key_pressed(Key::Escape)) {
                self.cancel_edit();
                self.context_menu = None;
            }
            return;
        }
        let modifiers = ctx.input(|i| i.modifiers);
        let active = self.model.selection.active;
        let extend = modifiers.shift;
        let command = modifiers.command;

        if ctx.input(|i| i.key_pressed(Key::Escape)) {
            self.context_menu = None;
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
                self.notify("关联返回将在后续里程碑实现");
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
                self.notify("查找替换将在 M5 实现");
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
            GridAction::None => {}
        }
    }

    fn show_cell_editor(&mut self, ui: &mut Ui) {
        let Some(edit) = &mut self.editing else {
            return;
        };
        let Some(rect) = self.grid.cell_rect(edit.pos.r, edit.pos.c) else {
            return;
        };
        let editor_rect = rect.shrink(1.0);
        let response = ui.put(
            editor_rect,
            TextEdit::singleline(&mut edit.text)
                .id(egui::Id::new("grid-cell-editor"))
                .frame(egui::Frame::NONE)
                .margin(Margin::symmetric(4, 2))
                .font(FontId::new(13.0, FontFamily::Proportional)),
        );
        if edit.request_focus {
            response.request_focus();
            edit.request_focus = false;
            edit.focused = true;
        }
        let escape = ui.input(|i| i.key_pressed(Key::Escape));
        let enter = ui.input(|i| i.key_pressed(Key::Enter));
        let tab = ui.input(|i| i.key_pressed(Key::Tab));
        let shift = ui.input(|i| i.modifiers.shift);
        let mut commit = false;
        let mut move_dir = None;
        if escape {
            self.cancel_edit();
            return;
        }
        if edit.focused && response.lost_focus() {
            commit = true;
        }
        if enter {
            commit = true;
        }
        if tab {
            commit = true;
            move_dir = Some((0, if shift { -1 } else { 1 }));
        }
        if commit {
            self.commit_edit(move_dir);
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
        egui::Area::new(egui::Id::new("grid-context"))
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
        if close {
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
                        ui.label(
                            RichText::new(text)
                                .color(if self.theme.dark {
                                    Color32::WHITE
                                } else {
                                    Color32::WHITE
                                })
                                .size(12.0),
                        );
                    });
            });
        let now = ctx.input(|i| i.time);
        if let Some((_, started)) = &mut self.toast {
            if *started == 0.0 {
                *started = now;
            } else if now - *started > 1.8 {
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
                    self.load_benchmark();
                    ui.close();
                }
                ui.separator();
                if ui.button("导入 xlsx…").clicked() {
                    ui.close();
                    if let Some(path) = rfd::FileDialog::new()
                        .add_filter("Excel 工作簿", &["xlsx", "xlsm"])
                        .pick_file()
                    {
                        match xlsx::read_xlsx(&path) {
                            Ok(workbook) => {
                                self.replace_workbook(workbook, false);
                                self.notify("已导入 xlsx");
                            }
                            Err(err) => self.notify(format!("导入失败：{err}")),
                        }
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
                        match csv::import_csv_files(&paths) {
                            Ok(workbook) => {
                                self.replace_workbook(workbook, false);
                                self.notify("已导入 CSV");
                            }
                            Err(err) => self.notify(format!("导入 CSV 失败：{err}")),
                        }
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
            if icon_button(
                ui,
                egui_phosphor::regular::SELECTION_PLUS,
                "合并单元格",
                false,
                true,
            ) {
                self.merge_cells();
            }
            if icon_button(
                ui,
                egui_phosphor::regular::SNOWFLAKE,
                "冻结至当前单元格",
                false,
                true,
            ) {
                self.model.set_freeze(active.r, active.c);
            }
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
            ui.separator();
            if icon_button(
                ui,
                egui_phosphor::regular::MAGNIFYING_GLASS,
                "查找 (M5)",
                false,
                true,
            ) {
                self.notify("查找替换将在 M5 实现");
            }
            if icon_button(
                ui,
                egui_phosphor::regular::PAINT_BRUSH,
                "格式刷 (M3)",
                false,
                true,
            ) {
                self.notify("格式刷将在 M3 实现");
            }
            if icon_button(ui, egui_phosphor::regular::ERASER, "清除格式", false, true) {
                let sheet_id = self.model.active_sheet_id.clone();
                let range = self.model.primary_range();
                self.model.clear_styles(&sheet_id, range);
            }
        });
    }

    fn formula_bar(&mut self, ui: &mut Ui) {
        let active = self.model.selection.active;
        let text = if let Some(edit) = &self.editing {
            edit.text.clone()
        } else {
            self.model.input_of(self.model.sheet(), active.r, active.c)
        };
        let bg = if self.theme.dark {
            Color32::from_rgb(0x22, 0x22, 0x22)
        } else {
            Color32::from_rgb(0xf5, 0xf5, 0xf5)
        };
        ui.horizontal_centered(|ui| {
            egui::Frame::NONE
                .fill(bg)
                .stroke(Stroke::new(1.0, self.theme.border))
                .inner_margin(Margin::symmetric(8, 3))
                .show(ui, |ui| {
                    ui.set_width(86.0);
                    ui.label(
                        RichText::new(cell_label(active.r, active.c))
                            .monospace()
                            .size(12.0)
                            .color(self.theme.text),
                    );
                });
            ui.label(RichText::new("fx").size(12.0).color(self.theme.header_text));
            egui::Frame::NONE
                .fill(bg)
                .stroke(Stroke::new(1.0, self.theme.border))
                .inner_margin(Margin::symmetric(8, 3))
                .show(ui, |ui| {
                    ui.set_width(ui.available_width());
                    ui.label(
                        RichText::new(&text)
                            .monospace()
                            .size(12.0)
                            .color(self.theme.text),
                    );
                });
        });
        if let Some(edit) = &self.editing {
            self.name_box = cell_label(edit.pos.r, edit.pos.c);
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
        ui.horizontal_centered(|ui| {
            egui::ScrollArea::horizontal()
                .id_salt("sheet-tabs")
                .show(ui, |ui| {
                    ui.horizontal(|ui| {
                        for (id, name, color) in sheets {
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
                            let text = RichText::new(name).color(text_color);
                            let response = ui.selectable_label(selected, text);
                            if response.clicked() {
                                self.model.set_active_sheet(&id);
                            }
                            response.context_menu(|ui| {
                                if ui.button("删除工作表").clicked() {
                                    self.model.remove_sheet(&id);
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
    }

    fn status_bar(&mut self, ui: &mut Ui) {
        let stats = self.model.selection_stats();
        let active = self.model.selection.active;
        let range = self.model.primary_range();
        let save_text = if self.model.autosave_suspended {
            "压测模式：不自动保存".to_owned()
        } else if self.model.doc_revision != self.last_saved_revision {
            "已修改".to_owned()
        } else {
            "已保存".to_owned()
        };
        ui.horizontal_centered(|ui| {
            ui.label(
                RichText::new(format!(
                    "{} · {} 个单元格 · 求和 {:.2} · 平均 {:.2} · 计数 {}",
                    range.label(),
                    stats.cells,
                    stats.sum,
                    stats.average,
                    stats.numeric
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
    fn ui(&mut self, ui: &mut Ui, _frame: &mut eframe::Frame) {
        self.handle_keyboard(ui.ctx());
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
                let action =
                    self.grid
                        .show(ui, &mut self.model, &self.theme, self.editing.is_some());
                self.handle_grid_action(action);
                self.show_cell_editor(ui);
            });

        self.show_context_menu(ui.ctx());
        self.show_toast(ui.ctx());
        self.maybe_autosave();
    }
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
