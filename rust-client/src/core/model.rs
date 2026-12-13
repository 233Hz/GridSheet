//! 编辑核心：选区、写入、格式、结构操作、排序、筛选、关联与撤销。

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use crate::core::fill::{compute_fill, copy_cell_for_fill};
use crate::core::format::{cell_input, format_number, parse_input};
use crate::core::formula::{ComputedCell, FormulaEngine};
use crate::core::history::History;
use crate::core::sheet::Sheet;
use crate::core::types::{
    BorderSide, BorderStyle, Borders, Cell, CellStyle, CellValue, HAlign, MAX_COLS, MAX_ROWS,
    NumberFormatId, Pos, Range, Selection, SheetLink, StylePatch, VAlign, clamp, key_col, key_row,
    merge_style as merge_style_value, norm_range,
};
use crate::core::workbook::Workbook;

#[derive(Clone, Debug)]
pub struct CellEdit {
    pub sheet_id: String,
    pub r: u32,
    pub c: u32,
    pub before: Option<Cell>,
    pub after: Option<Cell>,
}

#[derive(Clone, Debug)]
pub struct CellDraft {
    pub r: u32,
    pub c: u32,
    pub cell: Option<Cell>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SelectionStats {
    pub cells: u64,
    pub filled: u64,
    pub numeric: u64,
    pub sum: f64,
    pub average: f64,
    pub min: f64,
    pub max: f64,
}

#[derive(Clone, Debug)]
pub struct LinkMatch {
    pub link_id: String,
    pub target_sheet_id: String,
    pub target_col: u32,
    pub cells: Vec<Pos>,
}

#[derive(Clone, Debug)]
pub struct ClipboardData {
    pub sheet_id: String,
    pub range: Range,
    pub matrix: Vec<Vec<Option<Cell>>>,
    pub plain: String,
}

pub struct EditorModel {
    pub workbook: Workbook,
    pub engine: FormulaEngine,
    pub history: History,
    pub active_sheet_id: String,
    pub selection: Selection,
    pub clipboard: Option<ClipboardData>,
    pub cut_range: Option<(String, Range)>,
    pub revision: u64,
    pub doc_revision: u64,
    pub autosave_suspended: bool,
    doc_seq: u64,
    link_cache: LinkIndexCache,
}

type LinkIndex = HashMap<(String, u32), HashMap<String, Vec<Pos>>>;
type LinkIndexCache = RefCell<Option<(u64, LinkIndex)>>;

impl Default for EditorModel {
    fn default() -> Self {
        Self::new(None)
    }
}

impl EditorModel {
    pub fn new(workbook: Option<Workbook>) -> Self {
        let workbook = workbook.unwrap_or_default();
        let engine = FormulaEngine::new();
        for sheet in &workbook.sheets {
            engine.register_sheet(sheet);
        }
        let active_sheet_id = workbook
            .sheets
            .first()
            .map(|s| s.id.clone())
            .unwrap_or_default();

        Self {
            workbook,
            engine,
            history: History::new(300),
            active_sheet_id,
            selection: Selection::default(),
            clipboard: None,
            cut_range: None,
            revision: 0,
            doc_revision: 0,
            autosave_suspended: false,
            doc_seq: 0,
            link_cache: RefCell::new(None),
        }
    }

    pub fn sheet(&self) -> &Sheet {
        self.workbook
            .sheet_by_id(&self.active_sheet_id)
            .unwrap_or(&self.workbook.sheets[0])
    }

    /// 当前工作簿的稀疏单元格总数（用于大文件保护策略）。
    pub fn total_cells(&self) -> usize {
        self.workbook
            .sheets
            .iter()
            .map(|sheet| sheet.cells.len())
            .sum()
    }

    pub fn used_bounds_for_autofit(&mut self) -> (u32, u32) {
        let bounds = self.sheet_mut().used_bounds();
        (bounds.max_row, bounds.max_col)
    }

    pub fn sheet_mut(&mut self) -> &mut Sheet {
        let id = self.active_sheet_id.clone();
        if self.workbook.sheet_by_id(&id).is_none() {
            self.active_sheet_id = self.workbook.sheets[0].id.clone();
        }
        self.workbook
            .sheet_by_id_mut(&self.active_sheet_id)
            .expect("active sheet exists")
    }

    pub fn get_sheet(&self, id: &str) -> Option<&Sheet> {
        self.workbook.sheet_by_id(id)
    }

    pub fn bump(&mut self) {
        self.revision = self.revision.wrapping_add(1);
    }

    fn document_changed(&mut self) {
        self.doc_seq = self.doc_seq.wrapping_add(1);
        self.doc_revision = self.doc_revision.wrapping_add(1);
        self.bump();
    }

    // ------------------------------------------------------------------ 选区

    pub fn normalize_pos(&self, r: u32, c: u32) -> Pos {
        let r = clamp(r, 0, MAX_ROWS - 1);
        let c = clamp(c, 0, MAX_COLS - 1);
        match self.sheet().get_merge_at(r, c) {
            Some(m) => Pos::new(m.r1, m.c1),
            None => Pos::new(r, c),
        }
    }

    pub fn set_selection(&mut self, r: u32, c: u32, extend: bool, add: bool) {
        let pos = self.normalize_pos(r, c);
        if add {
            self.selection.ranges.insert(0, Range::single(pos.r, pos.c));
            self.selection.active = pos;
            self.selection.anchor = pos;
        } else if extend {
            self.selection.active = pos;
            let anchor = self.selection.anchor;
            let range = Range::normalized(anchor.r, anchor.c, pos.r, pos.c);
            if self.selection.ranges.is_empty() {
                self.selection.ranges = vec![range];
            } else {
                // 保留 Ctrl 多选的其他区域，只更新当前拖拽出来的第一块。
                self.selection.ranges[0] = range;
            }
        } else {
            self.selection.ranges = vec![Range::single(pos.r, pos.c)];
            self.selection.active = pos;
            self.selection.anchor = pos;
        }
        self.bump();
    }

    pub fn select_range(&mut self, range: Range, add: bool) {
        let range = norm_range(range);
        if add {
            self.selection.ranges.insert(0, range);
        } else {
            self.selection.ranges = vec![range];
        }
        self.selection.active = Pos::new(range.r1, range.c1);
        self.selection.anchor = self.selection.active;
        self.bump();
    }

    pub fn select_cols(&mut self, c1: u32, c2: u32) {
        let range = Range::normalized(0, c1, MAX_ROWS - 1, c2);
        self.selection.ranges = vec![range];
        self.selection.active = Pos::new(0, c1.min(c2));
        self.selection.anchor = Pos::new(0, c1.min(c2));
        self.bump();
    }

    pub fn select_rows(&mut self, r1: u32, r2: u32) {
        let range = Range::normalized(r1, 0, r2, MAX_COLS - 1);
        self.selection.ranges = vec![range];
        self.selection.active = Pos::new(r1.min(r2), 0);
        self.selection.anchor = Pos::new(r1.min(r2), 0);
        self.bump();
    }

    pub fn select_all(&mut self) {
        self.selection.ranges = vec![Range::new(0, 0, MAX_ROWS - 1, MAX_COLS - 1)];
        self.selection.active = Pos::default();
        self.selection.anchor = Pos::default();
        self.bump();
    }

    pub fn is_selected(&self, r: u32, c: u32) -> bool {
        self.selection
            .ranges
            .iter()
            .any(|range| range.contains(r, c))
    }

    pub fn primary_range(&self) -> Range {
        self.selection
            .ranges
            .first()
            .copied()
            .unwrap_or_else(|| Range::single(self.selection.active.r, self.selection.active.c))
    }

    pub fn selection_stats(&self) -> SelectionStats {
        let range = self.primary_range();
        let mut stats = SelectionStats {
            cells: range.cell_count(),
            ..Default::default()
        };
        let mut min = f64::INFINITY;
        let mut max = f64::NEG_INFINITY;
        self.sheet().for_each_in_range(range, |r, c, cell| {
            if cell.v.is_some() || cell.f.is_some() {
                stats.filled += 1;
            }
            if let Some(CellValue::Number(value)) =
                self.computed_value(self.sheet(), r, c, Some(cell))
                && value.is_finite()
            {
                stats.numeric += 1;
                stats.sum += value;
                min = min.min(value);
                max = max.max(value);
            }
        });
        if stats.numeric > 0 {
            stats.average = stats.sum / stats.numeric as f64;
            stats.min = min;
            stats.max = max;
        }
        stats
    }

    // ------------------------------------------------------------------ 值读取

    pub fn computed_cell(&self, sheet: &Sheet, r: u32, c: u32) -> ComputedCell {
        let cell = sheet.get(r, c);
        if cell.is_some_and(|cell| cell.f.is_some()) {
            self.engine.ensure_synced(&self.workbook.sheets);
        }
        self.engine.computed(sheet, r, c, cell)
    }

    pub fn computed_value(
        &self,
        sheet: &Sheet,
        r: u32,
        c: u32,
        cell: Option<&Cell>,
    ) -> Option<CellValue> {
        let target = cell.or_else(|| sheet.get(r, c))?;
        if target.f.is_none() {
            return target.v.clone();
        }
        self.engine.ensure_synced(&self.workbook.sheets);
        let computed = self.engine.computed(sheet, r, c, Some(target));
        if let Some(error) = computed.error {
            Some(CellValue::Text(error))
        } else {
            computed.value
        }
    }

    pub fn style_of(&self, sheet: &Sheet, r: u32, c: u32) -> &CellStyle {
        self.workbook
            .styles
            .get(sheet.get(r, c).and_then(|cell| cell.s))
    }

    pub fn display_text(&self, sheet: &Sheet, r: u32, c: u32) -> String {
        let Some(cell) = sheet.get(r, c) else {
            return String::new();
        };
        let computed = self.computed_cell(sheet, r, c);
        if let Some(error) = computed.error {
            return error;
        }
        let Some(value) = computed.value else {
            return String::new();
        };
        let style = self.workbook.styles.get(cell.s);
        match value {
            CellValue::Number(number) => format_number(number, style.num_fmt),
            CellValue::Bool(value) => {
                if value {
                    "TRUE".to_owned()
                } else {
                    "FALSE".to_owned()
                }
            }
            CellValue::Text(text) => text,
        }
    }

    pub fn input_of(&self, sheet: &Sheet, r: u32, c: u32) -> String {
        cell_input(sheet.get(r, c))
    }

    pub fn set_cell_input(&mut self, sheet_id: &str, r: u32, c: u32, text: &str) -> bool {
        let sheet = match self.workbook.sheet_by_id(sheet_id) {
            Some(sheet) => sheet,
            None => return false,
        };
        let before = sheet.get(r, c).cloned();
        let parsed = parse_input(text);
        let mut after = parsed.cell;
        if let Some(cell) = &mut after {
            let mut style_id = before.as_ref().and_then(|cell| cell.s);
            if let Some(patch) = &parsed.style {
                let merged = merge_style_value(Some(self.workbook.styles.get(style_id)), patch);
                style_id = Some(self.workbook.styles.intern(merged));
            }
            cell.s = style_id;
        } else if let Some(before) = &before
            && before.s.is_some()
        {
            after = Some(Cell {
                s: before.s,
                ..Default::default()
            });
        }
        if same_cell(before.as_ref(), after.as_ref()) {
            return false;
        }
        let coalesce = after
            .as_ref()
            .filter(|cell| cell.f.is_none())
            .map(|_| format!("edit:{sheet_id}:{r}:{c}"));
        let edits = vec![CellEdit {
            sheet_id: sheet_id.to_owned(),
            r,
            c,
            before,
            after,
        }];
        self.apply_edits("编辑单元格", edits, coalesce);
        true
    }

    /// 拖拽填充柄：按源区域生成序列并写入目标区域，随后选中并集。
    pub fn auto_fill(&mut self, source: Range, target: Range) -> bool {
        let sheet_id = self.active_sheet_id.clone();
        let drafts = {
            let sheet = self.sheet();
            compute_fill(source, target, |r, c| sheet.get(r, c).cloned())
        };
        if drafts.is_empty() {
            return false;
        }
        let drafts = drafts
            .into_iter()
            .filter(|draft| draft.r < MAX_ROWS && draft.c < MAX_COLS)
            .map(|draft| CellDraft {
                r: draft.r,
                c: draft.c,
                cell: draft.cell,
            })
            .collect();
        self.write_cells(&sheet_id, drafts, "自动填充");
        let union = Range::new(
            source.r1.min(target.r1),
            source.c1.min(target.c1),
            source.r2.max(target.r2),
            source.c2.max(target.c2),
        );
        self.select_range(union, false);
        true
    }

    /// Ctrl+D：使用源行（区域首行）向下填充，公式相对平移。
    pub fn fill_down(&mut self) -> bool {
        let sheet_id = self.active_sheet_id.clone();
        let range = self.primary_range();
        if range.r2 <= range.r1 {
            return false;
        }
        let mut drafts = Vec::new();
        for c in range.c1..=range.c2 {
            let source = self.sheet().get(range.r1, c).cloned();
            for r in range.r1 + 1..=range.r2 {
                drafts.push(CellDraft {
                    r,
                    c,
                    cell: copy_cell_for_fill(source.as_ref(), (r - range.r1) as i64, 0),
                });
            }
        }
        self.write_cells(&sheet_id, drafts, "向下填充")
    }

    /// Ctrl+R：使用源列（区域首列）向右填充，公式相对平移。
    pub fn fill_right(&mut self) -> bool {
        let sheet_id = self.active_sheet_id.clone();
        let range = self.primary_range();
        if range.c2 <= range.c1 {
            return false;
        }
        let mut drafts = Vec::new();
        for r in range.r1..=range.r2 {
            let source = self.sheet().get(r, range.c1).cloned();
            for c in range.c1 + 1..=range.c2 {
                drafts.push(CellDraft {
                    r,
                    c,
                    cell: copy_cell_for_fill(source.as_ref(), 0, (c - range.c1) as i64),
                });
            }
        }
        self.write_cells(&sheet_id, drafts, "向右填充")
    }

    pub fn clear_range(&mut self, sheet_id: &str, range: Range, keep_style: bool) {
        let Some(sheet) = self.workbook.sheet_by_id(sheet_id) else {
            return;
        };
        let mut edits = Vec::new();
        sheet.for_each_in_range(range, |r, c, cell| {
            let after = if keep_style && cell.s.is_some() {
                Some(Cell {
                    s: cell.s,
                    ..Default::default()
                })
            } else {
                None
            };
            if !same_cell(Some(cell), after.as_ref()) {
                edits.push(CellEdit {
                    sheet_id: sheet_id.to_owned(),
                    r,
                    c,
                    before: Some(cell.clone()),
                    after,
                });
            }
        });
        if !edits.is_empty() {
            self.apply_edits(if keep_style { "清除内容" } else { "清除" }, edits, None);
        }
    }

    pub fn clear_styles(&mut self, sheet_id: &str, range: Range) {
        let Some(sheet) = self.workbook.sheet_by_id(sheet_id) else {
            return;
        };
        let mut edits = Vec::new();
        sheet.for_each_in_range(range, |r, c, cell| {
            if cell.s.is_none() {
                return;
            }
            let after = if cell.v.is_some() || cell.f.is_some() {
                Some(Cell {
                    v: cell.v.clone(),
                    f: cell.f.clone(),
                    s: None,
                })
            } else {
                None
            };
            edits.push(CellEdit {
                sheet_id: sheet_id.to_owned(),
                r,
                c,
                before: Some(cell.clone()),
                after,
            });
        });
        if !edits.is_empty() {
            self.apply_edits("清除格式", edits, None);
        }
    }

    pub fn apply_style(&mut self, sheet_id: &str, range: Range, patch: StylePatch, label: &str) {
        let edits = self.style_edits(sheet_id, range, &patch);
        if !edits.is_empty() {
            self.apply_edits(label, edits, None);
        }
    }

    pub fn apply_borders(&mut self, sheet_id: &str, range: Range, mode: &str, color: &str) {
        let patch_for = |r: u32, c: u32| -> Option<StylePatch> {
            let side = |_name: &str| {
                Some(BorderSide {
                    style: BorderStyle::Thin,
                    color: color.to_owned(),
                })
            };
            let mut borders = Borders::default();
            if mode == "none" {
                let none = BorderStyle::None;
                borders.top = Some(BorderSide {
                    style: none,
                    color: color.to_owned(),
                });
                borders.right = Some(BorderSide {
                    style: none,
                    color: color.to_owned(),
                });
                borders.bottom = Some(BorderSide {
                    style: none,
                    color: color.to_owned(),
                });
                borders.left = Some(BorderSide {
                    style: none,
                    color: color.to_owned(),
                });
            } else if mode == "outer" {
                if r == range.r1 {
                    borders.top = side("top");
                }
                if r == range.r2 {
                    borders.bottom = side("bottom");
                }
                if c == range.c1 {
                    borders.left = side("left");
                }
                if c == range.c2 {
                    borders.right = side("right");
                }
                if borders.top.is_none()
                    && borders.right.is_none()
                    && borders.bottom.is_none()
                    && borders.left.is_none()
                {
                    return None;
                }
            } else {
                match mode {
                    "all" => {
                        borders.top = side("top");
                        borders.right = side("right");
                        borders.bottom = side("bottom");
                        borders.left = side("left");
                    }
                    "top" => borders.top = side("top"),
                    "bottom" => borders.bottom = side("bottom"),
                    "left" => borders.left = side("left"),
                    "right" => borders.right = side("right"),
                    _ => return None,
                }
            }
            Some(StylePatch {
                borders: Some(borders),
                ..Default::default()
            })
        };

        let edits = self.style_edits_with(sheet_id, range, patch_for);
        if !edits.is_empty() {
            self.apply_edits("设置边框", edits, None);
        }
    }

    fn style_edits(&mut self, sheet_id: &str, range: Range, patch: &StylePatch) -> Vec<CellEdit> {
        let patch = patch.clone();
        self.style_edits_with(sheet_id, range, move |_, _| Some(patch.clone()))
    }

    fn style_edits_with<F>(&mut self, sheet_id: &str, range: Range, patch_for: F) -> Vec<CellEdit>
    where
        F: Fn(u32, u32) -> Option<StylePatch>,
    {
        let used = match self.workbook.sheet_by_id_mut(sheet_id) {
            Some(sheet) => sheet.used_bounds(),
            None => return Vec::new(),
        };
        let Some(sheet) = self.workbook.sheet_by_id(sheet_id) else {
            return Vec::new();
        };
        let area = range.cell_count();
        let mut drafts: Vec<(u32, u32, Option<Cell>, CellStyle)> = Vec::new();
        {
            let mut collect = |r: u32, c: u32, cell: Option<&Cell>| {
                let Some(patch) = patch_for(r, c) else {
                    return;
                };
                let base = self.workbook.styles.get(cell.and_then(|cell| cell.s));
                let next = merge_style_value(Some(base), &patch);
                drafts.push((r, c, cell.cloned(), next));
            };
            if area <= 30_000 {
                for r in range.r1..=range.r2 {
                    for c in range.c1..=range.c2 {
                        collect(r, c, sheet.get(r, c));
                    }
                }
            } else {
                let clip = Range::new(
                    range.r1,
                    range.c1,
                    range.r2.min(used.max_row),
                    range.c2.min(used.max_col),
                );
                sheet.for_each_in_range(clip, |r, c, cell| collect(r, c, Some(cell)));
            }
        }
        if drafts.is_empty()
            && let Some(patch) = patch_for(range.r1, range.c1)
        {
            let cell = sheet.get(range.r1, range.c1);
            let base = self.workbook.styles.get(cell.and_then(|cell| cell.s));
            let next = merge_style_value(Some(base), &patch);
            drafts.push((range.r1, range.c1, cell.cloned(), next));
        }
        let mut edits = Vec::new();
        for (r, c, before, next) in drafts {
            let id = self.workbook.styles.intern(next);
            let after = match &before {
                Some(cell) => {
                    if id == 0 && cell.v.is_none() && cell.f.is_none() {
                        None
                    } else {
                        Some(Cell {
                            v: cell.v.clone(),
                            f: cell.f.clone(),
                            s: if id == 0 { None } else { Some(id) },
                        })
                    }
                }
                None => {
                    if id == 0 {
                        None
                    } else {
                        Some(Cell {
                            s: Some(id),
                            ..Default::default()
                        })
                    }
                }
            };
            if !same_cell(before.as_ref(), after.as_ref()) {
                edits.push(CellEdit {
                    sheet_id: sheet_id.to_owned(),
                    r,
                    c,
                    before,
                    after,
                });
            }
        }
        edits
    }

    pub fn set_cell_style_id(&mut self, sheet_id: &str, r: u32, c: u32, style_id: Option<u32>) {
        let Some(sheet) = self.workbook.sheet_by_id(sheet_id) else {
            return;
        };
        let before = sheet.get(r, c).cloned();
        if before.is_none() && style_id.is_none() {
            return;
        }
        let after = match &before {
            Some(cell) => Some(Cell {
                v: cell.v.clone(),
                f: cell.f.clone(),
                s: style_id,
            }),
            None => style_id.map(|s| Cell {
                s: Some(s),
                ..Default::default()
            }),
        };
        let edits = vec![CellEdit {
            sheet_id: sheet_id.to_owned(),
            r,
            c,
            before,
            after,
        }];
        self.apply_edits("设置格式", edits, None);
    }

    pub fn write_cells(&mut self, sheet_id: &str, drafts: Vec<CellDraft>, label: &str) -> bool {
        let Some(sheet) = self.workbook.sheet_by_id(sheet_id) else {
            return false;
        };
        let mut edits = Vec::new();
        for draft in drafts {
            let before = sheet.get(draft.r, draft.c).cloned();
            let after = draft.cell;
            if !same_cell(before.as_ref(), after.as_ref()) {
                edits.push(CellEdit {
                    sheet_id: sheet_id.to_owned(),
                    r: draft.r,
                    c: draft.c,
                    before,
                    after,
                });
            }
        }
        if edits.is_empty() {
            return false;
        }
        self.apply_edits(label, edits, None);
        true
    }

    pub fn apply_edits(&mut self, label: &str, edits: Vec<CellEdit>, coalesce_key: Option<String>) {
        if edits.is_empty() {
            return;
        }
        let has_formula = edits
            .iter()
            .any(|edit| edit.after.as_ref().is_some_and(|cell| cell.f.is_some()))
            || self.workbook_has_formulas();
        if has_formula {
            self.ensure_all_synced();
        }
        for edit in &edits {
            if let Some(sheet) = self.workbook.sheet_by_id_mut(&edit.sheet_id) {
                sheet.set_raw(edit.r, edit.c, edit.after.clone());
            }
        }
        for edit in &edits {
            if let Some(sheet) = self.workbook.sheet_by_id(&edit.sheet_id) {
                self.engine
                    .set_cell(sheet, edit.r, edit.c, edit.after.as_ref());
            }
        }
        let undo_edits = edits.clone();
        let redo_edits = edits;
        self.history.push(
            label,
            Box::new(move |model| model.restore_edits(&undo_edits, true)),
            Box::new(move |model| model.restore_edits(&redo_edits, false)),
            coalesce_key,
        );
        self.doc_seq = self.doc_seq.wrapping_add(1);
        self.doc_revision = self.doc_revision.wrapping_add(1);
        self.bump();
    }

    fn restore_edits(&mut self, edits: &[CellEdit], use_before: bool) {
        for edit in edits {
            let cell = if use_before {
                edit.before.clone()
            } else {
                edit.after.clone()
            };
            if let Some(sheet) = self.workbook.sheet_by_id_mut(&edit.sheet_id) {
                sheet.set_raw(edit.r, edit.c, cell.clone());
            }
        }
        for edit in edits {
            if let Some(sheet) = self.workbook.sheet_by_id(&edit.sheet_id) {
                let cell = if use_before {
                    edit.before.as_ref()
                } else {
                    edit.after.as_ref()
                };
                self.engine.set_cell(sheet, edit.r, edit.c, cell);
            }
        }
        self.doc_seq = self.doc_seq.wrapping_add(1);
        self.doc_revision = self.doc_revision.wrapping_add(1);
        self.bump();
    }

    pub fn workbook_has_formulas(&self) -> bool {
        self.workbook
            .sheets
            .iter()
            .any(|sheet| sheet.formula_count() > 0)
    }

    pub fn ensure_all_synced(&self) {
        self.engine.ensure_synced(&self.workbook.sheets);
    }

    // ------------------------------------------------------------------ 结构操作

    pub fn insert_rows(&mut self, at: u32, count: u32) {
        let sheet_id = self.active_sheet_id.clone();
        let Some(sheet) = self.workbook.sheet_by_id(&sheet_id) else {
            return;
        };
        let before = sheet.clone();
        let Some(sheet) = self.workbook.sheet_by_id_mut(&sheet_id) else {
            return;
        };
        sheet.clear_filter();
        sheet.insert_rows(at, count);
        let after = sheet.clone();
        self.engine
            .mark_dirty(self.workbook.sheet_by_id(&sheet_id).expect("sheet"));
        self.push_sheet_snapshot(format!("插入 {count} 行"), sheet_id, before, after);
        self.document_changed();
    }

    pub fn insert_cols(&mut self, at: u32, count: u32) {
        let sheet_id = self.active_sheet_id.clone();
        let Some(sheet) = self.workbook.sheet_by_id(&sheet_id) else {
            return;
        };
        let before = sheet.clone();
        let Some(sheet) = self.workbook.sheet_by_id_mut(&sheet_id) else {
            return;
        };
        sheet.clear_filter();
        sheet.insert_cols(at, count);
        let after = sheet.clone();
        self.engine
            .mark_dirty(self.workbook.sheet_by_id(&sheet_id).expect("sheet"));
        self.push_sheet_snapshot(format!("插入 {count} 列"), sheet_id, before, after);
        self.document_changed();
    }

    pub fn delete_rows(&mut self, at: u32, count: u32) {
        let sheet_id = self.active_sheet_id.clone();
        let Some(sheet) = self.workbook.sheet_by_id(&sheet_id) else {
            return;
        };
        let before = sheet.clone();
        let Some(sheet) = self.workbook.sheet_by_id_mut(&sheet_id) else {
            return;
        };
        sheet.clear_filter();
        sheet.delete_rows(at, count);
        let after = sheet.clone();
        self.engine
            .mark_dirty(self.workbook.sheet_by_id(&sheet_id).expect("sheet"));
        self.push_sheet_snapshot(format!("删除 {count} 行"), sheet_id, before, after);
        self.document_changed();
    }

    pub fn delete_cols(&mut self, at: u32, count: u32) {
        let sheet_id = self.active_sheet_id.clone();
        let Some(sheet) = self.workbook.sheet_by_id(&sheet_id) else {
            return;
        };
        let before = sheet.clone();
        let Some(sheet) = self.workbook.sheet_by_id_mut(&sheet_id) else {
            return;
        };
        sheet.clear_filter();
        sheet.delete_cols(at, count);
        let after = sheet.clone();
        self.engine
            .mark_dirty(self.workbook.sheet_by_id(&sheet_id).expect("sheet"));
        self.push_sheet_snapshot(format!("删除 {count} 列"), sheet_id, before, after);
        self.document_changed();
    }

    fn push_sheet_snapshot(
        &mut self,
        label: String,
        sheet_id: String,
        before: Sheet,
        after: Sheet,
    ) {
        let undo_id = sheet_id.clone();
        let redo_id = sheet_id;
        self.history.push(
            label,
            Box::new(move |model| {
                model.replace_sheet(&undo_id, before.clone());
            }),
            Box::new(move |model| {
                model.replace_sheet(&redo_id, after.clone());
            }),
            None,
        );
    }

    fn replace_sheet(&mut self, sheet_id: &str, snapshot: Sheet) {
        if let Some(slot) = self.workbook.sheets.iter_mut().find(|s| s.id == sheet_id) {
            *slot = snapshot;
        }
        if let Some(sheet) = self.workbook.sheet_by_id(sheet_id) {
            self.engine.mark_dirty(sheet);
        }
        self.doc_seq = self.doc_seq.wrapping_add(1);
        self.doc_revision = self.doc_revision.wrapping_add(1);
        self.bump();
    }

    // ------------------------------------------------------------------ 合并 / 冻结 / 尺寸

    pub fn merge_range(&mut self, range: Range) {
        let range = norm_range(range);
        if range.is_single() {
            return;
        }
        let sheet_id = self.active_sheet_id.clone();
        let Some(sheet) = self.workbook.sheet_by_id(&sheet_id) else {
            return;
        };
        let before = sheet.clone();
        let Some(sheet) = self.workbook.sheet_by_id_mut(&sheet_id) else {
            return;
        };
        let mut removed = Vec::new();
        for k in sheet.cells.keys() {
            let r = key_row(*k);
            let c = key_col(*k);
            if range.contains(r, c) && !(r == range.r1 && c == range.c1) {
                removed.push((r, c));
            }
        }
        for (r, c) in &removed {
            sheet.set_raw(*r, *c, None);
        }
        sheet.add_merge(range);
        let after = sheet.clone();
        self.engine
            .mark_dirty(self.workbook.sheet_by_id(&sheet_id).expect("sheet"));
        self.push_sheet_snapshot("合并单元格".to_owned(), sheet_id, before, after);
        self.document_changed();
    }

    pub fn unmerge_range(&mut self, range: Range) {
        let sheet_id = self.active_sheet_id.clone();
        let Some(sheet) = self.workbook.sheet_by_id(&sheet_id) else {
            return;
        };
        if !sheet.merges.iter().any(|m| m.intersects(range)) {
            return;
        }
        let before = sheet.clone();
        let Some(sheet) = self.workbook.sheet_by_id_mut(&sheet_id) else {
            return;
        };
        sheet.remove_merge(range);
        let after = sheet.clone();
        self.push_sheet_snapshot("取消合并".to_owned(), sheet_id, before, after);
        self.document_changed();
    }

    pub fn set_freeze(&mut self, rows: u32, cols: u32) {
        let sheet_id = self.active_sheet_id.clone();
        let Some(sheet) = self.workbook.sheet_by_id_mut(&sheet_id) else {
            return;
        };
        let before = (sheet.freeze_rows, sheet.freeze_cols);
        sheet.freeze_rows = clamp(rows, 0, 200);
        sheet.freeze_cols = clamp(cols, 0, 200);
        let after = (sheet.freeze_rows, sheet.freeze_cols);
        if before == after {
            return;
        }
        let undo_id = sheet_id.clone();
        let redo_id = sheet_id;
        self.history.push(
            "冻结窗格",
            Box::new(move |model| {
                if let Some(sheet) = model.workbook.sheet_by_id_mut(&undo_id) {
                    sheet.freeze_rows = before.0;
                    sheet.freeze_cols = before.1;
                }
                model.bump();
            }),
            Box::new(move |model| {
                if let Some(sheet) = model.workbook.sheet_by_id_mut(&redo_id) {
                    sheet.freeze_rows = after.0;
                    sheet.freeze_cols = after.1;
                }
                model.bump();
            }),
            None,
        );
        self.bump();
    }

    pub fn set_col_width(&mut self, col: u32, width: f32, auto: bool) {
        self.set_cols_width(&[col], width, auto);
    }

    /// 批量调整列宽（框选多列后拖动）：所有列使用同一宽度，只记一条撤销。
    pub fn set_cols_width(&mut self, cols: &[u32], width: f32, auto: bool) {
        if cols.is_empty() {
            return;
        }
        let sheet_id = self.active_sheet_id.clone();
        let Some(sheet) = self.workbook.sheet_by_id_mut(&sheet_id) else {
            return;
        };
        let mut before = Vec::with_capacity(cols.len());
        for &col in cols {
            let prev = if sheet.col_axis.has_custom(col) {
                Some(sheet.col_axis.size(col))
            } else {
                None
            };
            sheet.col_axis.set_size(col, width);
            before.push((col, prev));
        }
        let after = sheet.col_axis.size(cols[0]);
        if !before.iter().any(|(_, prev)| *prev != Some(after)) {
            return;
        }
        let undo_id = sheet_id.clone();
        let redo_id = sheet_id;
        let undo_cols = before;
        let redo_cols = cols.to_vec();
        self.history.push(
            if auto { "自动列宽" } else { "调整列宽" },
            Box::new(move |model| {
                if let Some(sheet) = model.workbook.sheet_by_id_mut(&undo_id) {
                    for &(col, prev) in &undo_cols {
                        match prev {
                            Some(size) => sheet.col_axis.set_size(col, size),
                            None => sheet.col_axis.reset_size(col),
                        }
                    }
                }
                model.bump();
            }),
            Box::new(move |model| {
                if let Some(sheet) = model.workbook.sheet_by_id_mut(&redo_id) {
                    for &col in &redo_cols {
                        sheet.col_axis.set_size(col, after);
                    }
                }
                model.bump();
            }),
            None,
        );
        self.bump();
    }

    pub fn set_row_height(&mut self, row: u32, height: f32, auto: bool) {
        self.set_rows_height(&[row], height, auto);
    }

    /// 批量调整行高（框选多行后拖动）：所有行使用同一高度，只记一条撤销。
    pub fn set_rows_height(&mut self, rows: &[u32], height: f32, auto: bool) {
        if rows.is_empty() {
            return;
        }
        let sheet_id = self.active_sheet_id.clone();
        let Some(sheet) = self.workbook.sheet_by_id_mut(&sheet_id) else {
            return;
        };
        let mut before = Vec::with_capacity(rows.len());
        for &row in rows {
            let prev = if sheet.row_axis.has_custom(row) {
                Some(sheet.row_axis.size(row))
            } else {
                None
            };
            sheet.row_axis.set_size(row, height);
            before.push((row, prev));
        }
        let after = sheet.row_axis.size(rows[0]);
        if !before.iter().any(|(_, prev)| *prev != Some(after)) {
            return;
        }
        let undo_id = sheet_id.clone();
        let redo_id = sheet_id;
        let undo_rows = before;
        let redo_rows = rows.to_vec();
        self.history.push(
            if auto { "自动行高" } else { "调整行高" },
            Box::new(move |model| {
                if let Some(sheet) = model.workbook.sheet_by_id_mut(&undo_id) {
                    for &(row, prev) in &undo_rows {
                        match prev {
                            Some(size) => sheet.row_axis.set_size(row, size),
                            None => sheet.row_axis.reset_size(row),
                        }
                    }
                }
                model.bump();
            }),
            Box::new(move |model| {
                if let Some(sheet) = model.workbook.sheet_by_id_mut(&redo_id) {
                    for &row in &redo_rows {
                        sheet.row_axis.set_size(row, after);
                    }
                }
                model.bump();
            }),
            None,
        );
        self.bump();
    }

    // ------------------------------------------------------------------ 排序

    pub fn sort_range(&mut self, range: Range, by_col: u32, asc: bool) -> bool {
        let sheet_id = self.active_sheet_id.clone();
        let used = match self.workbook.sheet_by_id_mut(&sheet_id) {
            Some(sheet) => sheet.used_bounds(),
            None => return false,
        };
        let r1 = range.r1.min(used.max_row);
        let r2 = range.r2.min(used.max_row);
        let c1 = range.c1.min(used.max_col);
        let c2 = range.c2.min(used.max_col);
        if r2 <= r1 {
            return true;
        }
        if (r2 - r1 + 1) as u64 > 100_000 {
            return false;
        }
        let sort_col = if by_col < c1 || by_col > c2 {
            c1
        } else {
            by_col
        };
        let has_filter = self
            .workbook
            .sheet_by_id(&sheet_id)
            .is_some_and(|sheet| sheet.filter_range.is_some());
        if has_filter {
            self.clear_filter();
        }
        let Some(sheet) = self.workbook.sheet_by_id(&sheet_id) else {
            return false;
        };
        let mut rows: Vec<(Vec<Option<Cell>>, Option<CellValue>)> = Vec::new();
        for r in r1..=r2 {
            let mut cells = Vec::new();
            for c in c1..=c2 {
                cells.push(sheet.get(r, c).cloned());
            }
            let value = self.computed_value(sheet, r, sort_col, sheet.get(r, sort_col));
            rows.push((cells, value));
        }
        rows.sort_by(|a, b| {
            let cmp = compare_values(a.1.as_ref(), b.1.as_ref());
            if asc { cmp } else { cmp.reverse() }
        });
        let mut edits = Vec::new();
        for (i, (cells, _)) in rows.iter().enumerate() {
            let r = r1 + i as u32;
            for (j, after) in cells.iter().enumerate() {
                let c = c1 + j as u32;
                let before = sheet.get(r, c).cloned();
                if !same_cell(before.as_ref(), after.as_ref()) {
                    edits.push(CellEdit {
                        sheet_id: sheet_id.clone(),
                        r,
                        c,
                        before,
                        after: after.clone(),
                    });
                }
            }
        }
        if !edits.is_empty() {
            self.apply_edits(if asc { "升序排序" } else { "降序排序" }, edits, None);
        }
        true
    }

    // ------------------------------------------------------------------ 筛选

    pub fn set_filter(&mut self, range: Range) {
        let range = norm_range(range);
        let columns = (range.c1..=range.c2).collect();
        self.set_filter_columns(range, columns, true);
    }

    /// 设置筛选区域，并指定实际启用筛选的列与首行是否为标题。
    pub fn set_filter_columns(&mut self, range: Range, columns: HashSet<u32>, has_header: bool) {
        let range = norm_range(range);
        let sheet = self.sheet_mut();
        sheet.filter_range = Some(range);
        sheet.filter_columns = columns
            .into_iter()
            .filter(|col| *col >= range.c1 && *col <= range.c2)
            .collect();
        if sheet.filter_columns.is_empty() {
            sheet.filter_columns = (range.c1..=range.c2).collect();
        }
        sheet.filter_has_header = has_header;
        sheet.filter_conditions.clear();
        sheet.row_axis.clear_hidden();
        self.bump();
    }

    /// 切换筛选区域是否把第一行当作标题行，并重新应用已有条件。
    pub fn set_filter_header(&mut self, has_header: bool) {
        if self.sheet().filter_range.is_none() {
            return;
        }
        self.sheet_mut().filter_has_header = has_header;
        self.apply_filters();
    }

    pub fn clear_filter(&mut self) {
        self.sheet_mut().clear_filter();
        self.bump();
    }

    pub fn set_filter_condition(&mut self, col: u32, values: Option<HashSet<String>>) {
        let sheet = self.sheet_mut();
        match values {
            Some(values) => {
                sheet.filter_conditions.insert(col, values);
            }
            None => {
                sheet.filter_conditions.remove(&col);
            }
        }
        self.apply_filters();
    }

    pub fn apply_filters(&mut self) {
        let sheet_id = self.active_sheet_id.clone();
        let Some(filter) = self.sheet().filter_range else {
            self.sheet_mut().row_axis.clear_hidden();
            self.bump();
            return;
        };
        let conditions = self.sheet().filter_conditions.clone();
        let start_row = self.sheet().filter_data_start().unwrap_or(filter.r1);
        let mut hidden = Vec::new();
        if !conditions.is_empty() {
            for r in start_row..=filter.r2 {
                for (col, values) in &conditions {
                    if *col < filter.c1 || *col > filter.c2 {
                        continue;
                    }
                    let text = self.display_text(self.sheet(), r, *col);
                    if !values.contains(&text) {
                        hidden.push(r);
                        break;
                    }
                }
            }
        }
        if let Some(sheet) = self.workbook.sheet_by_id_mut(&sheet_id) {
            sheet.row_axis.clear_hidden();
            for r in hidden {
                sheet.row_axis.set_hidden(r, true);
            }
        }
        self.bump();
    }

    /// 判断筛选区域第一行是否更像标题行。
    ///
    /// 纯数字 / 布尔 / 公式的首行一律视为数据，避免没有表头的数据表丢掉第一行；
    /// 文本首行只有在其下方出现明显不同的数据类型时才视为标题。
    pub fn filter_range_has_header(&self, range: Range) -> bool {
        let range = norm_range(range);
        if range.r1 >= range.r2 {
            return false;
        }
        let sheet = self.sheet();
        let mut header_score = 0i32;
        let mut data_score = 0i32;
        for c in range.c1..=range.c2 {
            let Some(cell) = sheet.get(range.r1, c) else {
                continue;
            };
            // 有加粗 / 填充 / 边框的首行通常就是标题行，即使整列都是文本。
            let first_style = self.workbook.styles.get(cell.s);
            let second_style = sheet
                .get(range.r1 + 1, c)
                .map(|cell| self.workbook.styles.get(cell.s));
            let styled =
                first_style.bold() || first_style.bg.is_some() || first_style.borders.is_some();
            let second_styled = second_style
                .is_some_and(|style| style.bold() || style.bg.is_some() || style.borders.is_some());
            if styled && !second_styled {
                header_score += 3;
            }
            if cell.f.is_some() {
                data_score += 2;
                continue;
            }
            match cell.v.as_ref() {
                Some(CellValue::Number(_)) | Some(CellValue::Bool(_)) => {
                    data_score += 2;
                    continue;
                }
                Some(CellValue::Text(_)) => {}
                None => continue,
            }
            let mut text_rows = 0;
            let mut other_rows = 0;
            let end = range.r2.min(range.r1.saturating_add(30));
            for r in range.r1 + 1..=end {
                match sheet.get(r, c).and_then(|cell| cell.v.as_ref()) {
                    Some(CellValue::Text(_)) => text_rows += 1,
                    Some(_) => other_rows += 1,
                    None => {}
                }
            }
            if other_rows > text_rows {
                header_score += 1;
            } else {
                data_score += 1;
            }
        }
        header_score > data_score
    }

    // ------------------------------------------------------------------ 撤销 / 重做

    pub fn undo(&mut self) {
        let mut history = std::mem::take(&mut self.history);
        history.undo(self);
        self.history = history;
        self.doc_seq = self.doc_seq.wrapping_add(1);
        self.doc_revision = self.doc_revision.wrapping_add(1);
        self.bump();
    }

    pub fn redo(&mut self) {
        let mut history = std::mem::take(&mut self.history);
        history.redo(self);
        self.history = history;
        self.doc_seq = self.doc_seq.wrapping_add(1);
        self.doc_revision = self.doc_revision.wrapping_add(1);
        self.bump();
    }

    // ------------------------------------------------------------------ 工作簿

    pub fn set_active_sheet(&mut self, id: &str) {
        if self.workbook.sheet_by_id(id).is_none() {
            return;
        }
        self.active_sheet_id = id.to_owned();
        self.selection = Selection::default();
        self.bump();
    }

    pub fn add_sheet(&mut self) -> String {
        let id = {
            let sheet = self.workbook.add_sheet(None, None);
            sheet.id.clone()
        };
        if let Some(sheet) = self.workbook.sheet_by_id(&id) {
            self.engine.register_sheet(sheet);
        }
        self.active_sheet_id = id.clone();
        self.selection = Selection::default();
        self.document_changed();
        id
    }

    pub fn add_link(
        &mut self,
        a: crate::core::types::LinkSide,
        b: crate::core::types::LinkSide,
    ) -> SheetLink {
        let id = self.workbook.next_link_id();
        let link = SheetLink { id, a, b };
        self.workbook.links.push(link.clone());
        self.document_changed();
        link
    }

    pub fn remove_link(&mut self, id: &str) -> bool {
        let before = self.workbook.links.len();
        self.workbook.links.retain(|link| link.id != id);
        if self.workbook.links.len() == before {
            return false;
        }
        self.document_changed();
        true
    }

    fn in_link_side(side: &crate::core::types::LinkSide, sheet_id: &str, r: u32, c: u32) -> bool {
        side.sheet_id == sheet_id && side.col == c && r >= side.r1 && r <= side.r2
    }

    pub fn has_link_at(&self, sheet_id: &str, r: u32, c: u32) -> bool {
        self.workbook.links.iter().any(|link| {
            Self::in_link_side(&link.a, sheet_id, r, c)
                || Self::in_link_side(&link.b, sheet_id, r, c)
        })
    }

    pub fn lookup_links(&self, sheet_id: &str, r: u32, c: u32) -> Vec<LinkMatch> {
        let Some(sheet) = self.get_sheet(sheet_id) else {
            return Vec::new();
        };
        let key = self.display_text(sheet, r, c).trim().to_owned();
        if key.is_empty() {
            return Vec::new();
        }
        let mut out = Vec::new();
        let mut cache = self.link_cache.borrow_mut();
        let stale = cache.as_ref().is_none_or(|(seq, _)| *seq != self.doc_seq);
        if stale {
            let mut indexes: HashMap<(String, u32), HashMap<String, Vec<Pos>>> = HashMap::new();
            for link in &self.workbook.links {
                for side in [&link.a, &link.b] {
                    let key = (side.sheet_id.clone(), side.col);
                    if indexes.contains_key(&key) {
                        continue;
                    }
                    let mut map: HashMap<String, Vec<Pos>> = HashMap::new();
                    if let Some(sheet) = self.get_sheet(&side.sheet_id) {
                        let end = side.r2.min(MAX_ROWS - 1);
                        for row in side.r1..=end {
                            let text = self.display_text(sheet, row, side.col).trim().to_owned();
                            if text.is_empty() {
                                continue;
                            }
                            map.entry(text).or_default().push(Pos::new(row, side.col));
                        }
                    }
                    indexes.insert(key, map);
                }
            }
            *cache = Some((self.doc_seq, indexes));
        }
        let indexes = &cache.as_ref().expect("link cache").1;
        for link in &self.workbook.links {
            let other = if Self::in_link_side(&link.a, sheet_id, r, c) {
                Some(&link.b)
            } else if Self::in_link_side(&link.b, sheet_id, r, c) {
                Some(&link.a)
            } else {
                None
            };
            let Some(other) = other else {
                continue;
            };
            if let Some(cells) = indexes
                .get(&(other.sheet_id.clone(), other.col))
                .and_then(|index| index.get(&key))
                && !cells.is_empty()
            {
                out.push(LinkMatch {
                    link_id: link.id.clone(),
                    target_sheet_id: other.sheet_id.clone(),
                    target_col: other.col,
                    cells: cells.clone(),
                });
            }
        }
        out
    }

    pub fn restore_selection(&mut self, selection: Selection) {
        self.selection = selection;
        self.bump();
    }

    pub fn remove_sheet(&mut self, id: &str) -> bool {
        let Some(sheet) = self.workbook.sheet_by_id(id).cloned() else {
            return false;
        };
        if !self.workbook.remove_sheet(id) {
            return false;
        }
        self.workbook
            .links
            .retain(|link| link.a.sheet_id != id && link.b.sheet_id != id);
        self.engine.unregister_sheet(&sheet.name);
        if self.active_sheet_id == id {
            self.active_sheet_id = self.workbook.sheets[0].id.clone();
            self.selection = Selection::default();
        }
        self.document_changed();
        true
    }

    pub fn rename_sheet(&mut self, id: &str, name: &str) {
        let Some(sheet) = self.workbook.sheet_by_id(id) else {
            return;
        };
        let next = self.workbook.unique_sheet_name(name, Some(id));
        if next == sheet.name {
            return;
        }
        let before = sheet.name.clone();
        let sheet_name = next.clone();
        if let Some(sheet) = self.workbook.sheet_by_id_mut(id) {
            sheet.name = next;
        }
        self.engine.rename_sheet(&before, &sheet_name);
        let undo_id = id.to_owned();
        let redo_id = id.to_owned();
        let undo_name = before.clone();
        let redo_name = sheet_name;
        self.history.push(
            "重命名工作表",
            Box::new(move |model| {
                model.set_sheet_name(&undo_id, &undo_name);
            }),
            Box::new(move |model| {
                model.set_sheet_name(&redo_id, &redo_name);
            }),
            None,
        );
        self.document_changed();
    }

    fn set_sheet_name(&mut self, id: &str, name: &str) {
        let old = self
            .workbook
            .sheet_by_id(id)
            .map(|sheet| sheet.name.clone());
        if let Some(old) = old {
            if let Some(sheet) = self.workbook.sheet_by_id_mut(id) {
                sheet.name = name.to_owned();
            }
            self.engine.rename_sheet(&old, name);
        }
        self.document_changed();
    }

    pub fn move_sheet(&mut self, from: usize, to: usize) {
        if from == to || from >= self.workbook.sheets.len() {
            return;
        }
        let sheet = self.workbook.sheets.remove(from);
        let to = to.min(self.workbook.sheets.len());
        self.workbook.sheets.insert(to, sheet);
        self.document_changed();
    }

    pub fn set_sheet_color(&mut self, id: &str, color: Option<String>) {
        if let Some(sheet) = self.workbook.sheet_by_id_mut(id) {
            sheet.color = color;
            self.document_changed();
        }
    }

    /// 追加导入：复制指定工作表到当前工作簿，重名自动改名并改写公式表名。
    pub fn append_workbook(&mut self, source: Workbook, sheet_ids: &[String]) -> Vec<String> {
        let created = crate::core::merge::append_sheets(&mut self.workbook, &source, sheet_ids);
        for id in &created {
            if let Some(sheet) = self.workbook.sheet_by_id(id) {
                self.engine.register_sheet(sheet);
                self.engine.mark_dirty(sheet);
            }
        }
        if let Some(first) = created.first() {
            self.active_sheet_id = first.clone();
            self.selection = Selection::default();
        }
        if !created.is_empty() {
            self.document_changed();
        }
        created
    }

    pub fn reset(&mut self, workbook: Workbook, active_sheet_id: Option<&str>) {
        self.workbook = workbook;
        self.engine = FormulaEngine::new();
        for sheet in &self.workbook.sheets {
            self.engine.register_sheet(sheet);
        }
        self.active_sheet_id = active_sheet_id
            .and_then(|id| self.workbook.sheet_by_id(id))
            .map(|sheet| sheet.id.clone())
            .unwrap_or_else(|| self.workbook.sheets[0].id.clone());
        self.selection = Selection::default();
        self.history.clear();
        self.clipboard = None;
        self.cut_range = None;
        self.document_changed();
    }

    pub fn sync_all_formulas(&mut self) {
        if self.workbook_has_formulas() {
            self.engine.ensure_synced(&self.workbook.sheets);
        }
        self.bump();
    }

    pub fn find_matches(
        &self,
        sheet_id: &str,
        query: &str,
        case_sensitive: bool,
        whole_cell: bool,
    ) -> Vec<(String, u32, u32)> {
        let mut out = Vec::new();
        if query.is_empty() {
            return out;
        }
        let needle = if case_sensitive {
            query.to_owned()
        } else {
            query.to_lowercase()
        };
        // 查找只针对当前工作表（对齐 Web）。
        for sheet in &self.workbook.sheets {
            if sheet.id != sheet_id {
                continue;
            }
            for key in sheet.cells.keys() {
                let r = key_row(*key);
                let c = key_col(*key);
                let text = self.display_text(sheet, r, c);
                if text.is_empty() {
                    continue;
                }
                let hay = if case_sensitive {
                    text.clone()
                } else {
                    text.to_lowercase()
                };
                let hit = if whole_cell {
                    hay == needle
                } else {
                    hay.contains(&needle)
                };
                if hit {
                    out.push((sheet.id.clone(), r, c));
                }
            }
        }
        out
    }

    pub fn label_of(&self, range: Range) -> String {
        range.label()
    }
}

fn same_cell(a: Option<&Cell>, b: Option<&Cell>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => a.v == b.v && a.f == b.f && a.s == b.s,
        _ => false,
    }
}

/// 中文/数字自然排序：`item2` < `item10`，`2` < `10`。
pub(crate) fn natural_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let mut i = 0;
    let mut j = 0;
    while i < a.len() && j < b.len() {
        if a[i].is_ascii_digit() && b[j].is_ascii_digit() {
            let start_a = i;
            let start_b = j;
            while i < a.len() && a[i].is_ascii_digit() {
                i += 1;
            }
            while j < b.len() && b[j].is_ascii_digit() {
                j += 1;
            }
            let da: String = a[start_a..i].iter().collect();
            let db: String = b[start_b..j].iter().collect();
            let ta = da.trim_start_matches('0');
            let tb = db.trim_start_matches('0');
            let ta = if ta.is_empty() { "0" } else { ta };
            let tb = if tb.is_empty() { "0" } else { tb };
            let ord = ta.len().cmp(&tb.len()).then_with(|| ta.cmp(tb));
            if ord != Ordering::Equal {
                return ord;
            }
            continue;
        }
        let ca = a[i].to_lowercase().next().unwrap_or(a[i]);
        let cb = b[j].to_lowercase().next().unwrap_or(b[j]);
        let ord = ca.cmp(&cb);
        if ord != Ordering::Equal {
            return ord;
        }
        i += 1;
        j += 1;
    }
    (a.len() - i).cmp(&(b.len() - j))
}

fn compare_values(a: Option<&CellValue>, b: Option<&CellValue>) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let a_empty = match a {
        None => true,
        Some(CellValue::Text(text)) => text.is_empty(),
        _ => false,
    };
    let b_empty = match b {
        None => true,
        Some(CellValue::Text(text)) => text.is_empty(),
        _ => false,
    };
    match (a_empty, b_empty) {
        (true, true) => return Ordering::Equal,
        (true, false) => return Ordering::Greater,
        (false, true) => return Ordering::Less,
        _ => {}
    }
    match (a, b) {
        (Some(CellValue::Number(a)), Some(CellValue::Number(b))) => {
            a.partial_cmp(b).unwrap_or(Ordering::Equal)
        }
        (Some(CellValue::Number(_)), _) => Ordering::Less,
        (_, Some(CellValue::Number(_))) => Ordering::Greater,
        (Some(CellValue::Text(a)), Some(CellValue::Text(b))) => natural_cmp(a, b),
        (Some(CellValue::Bool(a)), Some(CellValue::Bool(b))) => a.cmp(b),
        _ => Ordering::Equal,
    }
}

// Keep unused imports available for later milestones.
#[allow(dead_code)]
fn _unused(_: HAlign, _: VAlign, _: NumberFormatId, _: Borders) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batch_resize_columns_and_rows_uses_single_undo() {
        let mut model = EditorModel::default();
        let default_col = model.sheet().col_axis.size(1);
        model.set_cols_width(&[0, 2, 3], 140.0, false);
        for c in [0, 2, 3] {
            assert_eq!(model.sheet().col_axis.size(c), 140.0);
        }
        assert_eq!(model.sheet().col_axis.size(1), default_col);
        model.undo();
        for c in [0, 2, 3] {
            assert_eq!(model.sheet().col_axis.size(c), default_col);
        }
        model.redo();
        for c in [0, 2, 3] {
            assert_eq!(model.sheet().col_axis.size(c), 140.0);
        }

        let default_row = model.sheet().row_axis.size(2);
        model.set_rows_height(&[1, 5], 44.0, false);
        assert_eq!(model.sheet().row_axis.size(1), 44.0);
        assert_eq!(model.sheet().row_axis.size(5), 44.0);
        assert_eq!(model.sheet().row_axis.size(2), default_row);
        model.undo();
        assert_eq!(model.sheet().row_axis.size(1), default_row);
        assert_eq!(model.sheet().row_axis.size(5), default_row);
    }

    #[test]
    fn edit_undo_redo() {
        let mut model = EditorModel::default();
        let sheet = model.active_sheet_id.clone();
        assert!(model.set_cell_input(&sheet, 0, 0, "42"));
        assert_eq!(model.display_text(model.sheet(), 0, 0), "42");
        model.undo();
        assert_eq!(model.display_text(model.sheet(), 0, 0), "");
        model.redo();
        assert_eq!(model.display_text(model.sheet(), 0, 0), "42");
    }

    #[test]
    fn formula_evaluation() {
        let mut model = EditorModel::default();
        let sheet = model.active_sheet_id.clone();
        model.set_cell_input(&sheet, 0, 0, "1");
        model.set_cell_input(&sheet, 1, 0, "2");
        model.set_cell_input(&sheet, 2, 0, "=SUM(A1:A2)");
        assert_eq!(model.display_text(model.sheet(), 2, 0), "3");
    }

    #[test]
    fn insert_delete_and_sort() {
        let mut model = EditorModel::default();
        let sheet = model.active_sheet_id.clone();
        for (r, value) in [(0, "b"), (1, "a"), (2, "c")] {
            model.set_cell_input(&sheet, r, 0, value);
        }
        model.sort_range(Range::new(0, 0, 2, 0), 0, true);
        assert_eq!(model.display_text(model.sheet(), 0, 0), "a");
        assert_eq!(model.display_text(model.sheet(), 1, 0), "b");
        model.insert_rows(0, 1);
        assert_eq!(model.display_text(model.sheet(), 1, 0), "a");
        model.delete_rows(0, 1);
        assert_eq!(model.display_text(model.sheet(), 0, 0), "a");
    }

    #[test]
    fn fill_down_translates_formulas_and_undoes() {
        let mut model = EditorModel::default();
        let sheet = model.active_sheet_id.clone();
        model.set_cell_input(&sheet, 0, 0, "1");
        model.set_cell_input(&sheet, 0, 1, "=A1*2");
        model.select_range(Range::new(0, 0, 2, 1), false);
        assert!(model.fill_down());
        assert_eq!(model.display_text(model.sheet(), 1, 0), "1");
        assert_eq!(model.display_text(model.sheet(), 1, 1), "2");
        assert_eq!(model.display_text(model.sheet(), 2, 1), "2");
        model.undo();
        assert_eq!(model.display_text(model.sheet(), 1, 1), "");
    }

    #[test]
    fn auto_fill_number_series() {
        let mut model = EditorModel::default();
        let sheet = model.active_sheet_id.clone();
        model.set_cell_input(&sheet, 0, 0, "2");
        model.set_cell_input(&sheet, 1, 0, "4");
        assert!(model.auto_fill(Range::new(0, 0, 1, 0), Range::new(2, 0, 3, 0)));
        assert_eq!(model.display_text(model.sheet(), 2, 0), "6");
        assert_eq!(model.display_text(model.sheet(), 3, 0), "8");
        assert_eq!(model.primary_range(), Range::new(0, 0, 3, 0));
    }

    #[test]
    fn link_lookup_tracks_edits() {
        let mut model = EditorModel::default();
        let first = model.active_sheet_id.clone();
        let second = model.add_sheet();
        let sheet_second = second.clone();
        let sheet_first = first.clone();
        model.set_cell_input(&sheet_first, 0, 0, "k1");
        model.set_cell_input(&sheet_second, 0, 0, "k1");
        model.add_link(
            crate::core::types::LinkSide {
                sheet_id: first.clone(),
                col: 0,
                r1: 0,
                r2: 5,
            },
            crate::core::types::LinkSide {
                sheet_id: second.clone(),
                col: 0,
                r1: 0,
                r2: 5,
            },
        );
        let hit = model.lookup_links(&first, 0, 0);
        assert_eq!(hit.len(), 1);
        assert_eq!(hit[0].cells, vec![Pos::new(0, 0)]);
        model.set_cell_input(&sheet_second, 0, 0, "changed");
        assert!(model.lookup_links(&first, 0, 0).is_empty());
    }

    #[test]
    fn remove_sheet_cleans_links() {
        let mut model = EditorModel::default();
        let first = model.active_sheet_id.clone();
        let second = model.add_sheet();
        let a = crate::core::types::LinkSide {
            sheet_id: first.clone(),
            col: 0,
            r1: 0,
            r2: 5,
        };
        let b = crate::core::types::LinkSide {
            sheet_id: second.clone(),
            col: 0,
            r1: 0,
            r2: 5,
        };
        model.add_link(a, b);
        assert_eq!(model.workbook.links.len(), 1);
        model.remove_sheet(&second);
        assert!(model.workbook.links.is_empty());
    }

    #[test]
    fn sort_uses_natural_numeric_order() {
        let mut model = EditorModel::default();
        let sheet = model.active_sheet_id.clone();
        for (r, value) in [(0, "item10"), (1, "item2"), (2, "Item1")] {
            model.set_cell_input(&sheet, r, 0, value);
        }
        model.sort_range(Range::new(0, 0, 2, 0), 0, true);
        assert_eq!(model.display_text(model.sheet(), 0, 0), "Item1");
        assert_eq!(model.display_text(model.sheet(), 1, 0), "item2");
        assert_eq!(model.display_text(model.sheet(), 2, 0), "item10");
    }

    #[test]
    fn ctrl_multi_selection_survives_drag_extend() {
        let mut model = EditorModel::default();
        model.select_range(Range::new(0, 0, 1, 1), false);
        model.set_selection(3, 3, false, true);
        model.set_selection(4, 4, true, false);
        assert_eq!(model.selection.ranges.len(), 2);
        assert!(model.selection.ranges[0].contains(4, 4));
        assert_eq!(model.selection.ranges[1], Range::new(0, 0, 1, 1));
    }

    #[test]
    fn filter_hides_rows() {
        let mut model = EditorModel::default();
        let sheet = model.active_sheet_id.clone();
        model.set_cell_input(&sheet, 0, 0, "标题");
        model.set_cell_input(&sheet, 1, 0, "保留");
        model.set_cell_input(&sheet, 2, 0, "隐藏");
        model.set_filter(Range::new(0, 0, 2, 0));
        let mut keep = HashSet::new();
        keep.insert("保留".to_owned());
        model.set_filter_condition(0, Some(keep));
        assert!(!model.sheet().row_axis.is_hidden(1));
        assert!(model.sheet().row_axis.is_hidden(2));
        model.clear_filter();
        assert!(!model.sheet().row_axis.is_hidden(2));
    }

    #[test]
    fn filter_without_header_includes_first_row() {
        let mut model = EditorModel::default();
        let sheet = model.active_sheet_id.clone();
        for (r, value) in [(0, "1"), (1, "3"), (2, "5")] {
            model.set_cell_input(&sheet, r, 0, value);
        }
        let range = Range::new(0, 0, 2, 0);
        assert!(!model.filter_range_has_header(range));
        model.set_filter_columns(range, HashSet::from([0]), false);
        model.set_filter_condition(0, Some(HashSet::from(["1".to_owned()])));
        assert!(!model.sheet().row_axis.is_hidden(0));
        assert!(model.sheet().row_axis.is_hidden(1));
        assert!(model.sheet().row_axis.is_hidden(2));
    }

    #[test]
    fn filter_columns_are_limited_to_selection() {
        let mut model = EditorModel::default();
        model.set_filter_columns(Range::new(0, 0, 5, 3), HashSet::from([0, 2]), true);
        assert!(model.sheet().filter_column_enabled(0));
        assert!(!model.sheet().filter_column_enabled(1));
        assert!(model.sheet().filter_column_enabled(2));
        assert!(!model.sheet().filter_column_enabled(3));
    }
}
