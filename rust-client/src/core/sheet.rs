//! 工作表：稀疏单元格 + 合并区 + 行高列宽 + 冻结。

use std::collections::{HashMap, HashSet};

use crate::core::axis::Axis;
use crate::core::types::{
    Cell, DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT, MAX_COLS, MAX_ROWS, MIN_COL_WIDTH, MIN_ROW_HEIGHT,
    Range, UsedBounds, key, key_col, key_row, norm_range,
};

#[derive(Clone, Debug)]
pub struct Sheet {
    pub id: String,
    pub name: String,
    pub color: Option<String>,
    pub cells: HashMap<u64, Cell>,
    pub merges: Vec<Range>,
    pub freeze_rows: u32,
    pub freeze_cols: u32,
    pub filter_range: Option<Range>,
    /// 当前筛选区域中真正启用了筛选的列（漏斗按钮只显示在这些列上）。
    pub filter_columns: HashSet<u32>,
    /// 筛选区域第一行是否为标题行；无标题的数据表会把第一行也作为筛选值。
    pub filter_has_header: bool,
    pub filter_conditions: HashMap<u32, HashSet<String>>,
    pub row_axis: Axis,
    pub col_axis: Axis,
    merge_index: HashMap<u64, Range>,
    max_row: i64,
    max_col: i64,
    bounds_dirty: bool,
    formula_total: usize,
}

impl Sheet {
    pub fn new(id: impl Into<String>, name: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            color: None,
            cells: HashMap::new(),
            merges: Vec::new(),
            freeze_rows: 0,
            freeze_cols: 0,
            filter_range: None,
            filter_columns: HashSet::new(),
            filter_has_header: true,
            filter_conditions: HashMap::new(),
            row_axis: Axis::new(MAX_ROWS, DEFAULT_ROW_HEIGHT, MIN_ROW_HEIGHT),
            col_axis: Axis::new(MAX_COLS, DEFAULT_COL_WIDTH, MIN_COL_WIDTH),
            merge_index: HashMap::new(),
            max_row: -1,
            max_col: -1,
            bounds_dirty: false,
            formula_total: 0,
        }
    }

    pub fn formula_count(&self) -> usize {
        self.formula_total
    }

    pub fn clear_filter(&mut self) {
        self.filter_range = None;
        self.filter_columns.clear();
        self.filter_has_header = true;
        self.filter_conditions.clear();
        self.row_axis.clear_hidden();
    }

    /// 筛选数据行的起始行（跳过标题行，若该区域被识别为有标题）。
    pub fn filter_data_start(&self) -> Option<u32> {
        self.filter_range
            .map(|range| range.r1 + u32::from(self.filter_has_header))
    }

    pub fn filter_column_enabled(&self, col: u32) -> bool {
        self.filter_range.is_some() && self.filter_columns.contains(&col)
    }

    pub fn get(&self, r: u32, c: u32) -> Option<&Cell> {
        self.cells.get(&key(r, c))
    }

    pub fn get_cloned(&self, r: u32, c: u32) -> Option<Cell> {
        self.cells.get(&key(r, c)).cloned()
    }

    pub fn has(&self, r: u32, c: u32) -> bool {
        self.cells.contains_key(&key(r, c))
    }

    /// 写入原始单元格；None 表示删除。返回是否发生变化。
    pub fn set_raw(&mut self, r: u32, c: u32, cell: Option<Cell>) -> bool {
        let k = key(r, c);
        let prev = self.cells.get(&k).cloned();
        match cell {
            None => {
                if prev.is_none() {
                    return false;
                }
                self.cells.remove(&k);
                if prev.as_ref().and_then(|c| c.f.as_ref()).is_some() {
                    self.formula_total = self.formula_total.saturating_sub(1);
                }
                if r as i64 == self.max_row || c as i64 == self.max_col {
                    self.bounds_dirty = true;
                }
                true
            }
            Some(cell) => {
                if let Some(prev) = &prev
                    && prev.v == cell.v
                    && prev.f == cell.f
                    && prev.s == cell.s
                {
                    return false;
                }
                let had_formula = prev.as_ref().and_then(|c| c.f.as_ref()).is_some();
                let has_formula = cell.f.is_some();
                if had_formula != has_formula {
                    if has_formula {
                        self.formula_total += 1;
                    } else {
                        self.formula_total = self.formula_total.saturating_sub(1);
                    }
                }
                if r as i64 > self.max_row {
                    self.max_row = r as i64;
                }
                if c as i64 > self.max_col {
                    self.max_col = c as i64;
                }
                self.cells.insert(k, cell);
                true
            }
        }
    }

    pub fn used_bounds(&mut self) -> UsedBounds {
        if self.bounds_dirty || (!self.cells.is_empty() && (self.max_row < 0 || self.max_col < 0)) {
            self.recompute_bounds();
        }
        UsedBounds {
            rows: (self.max_row + 1).max(0) as u32,
            cols: (self.max_col + 1).max(0) as u32,
            max_row: self.max_row.max(0) as u32,
            max_col: self.max_col.max(0) as u32,
        }
    }

    pub fn recompute_bounds(&mut self) {
        let mut max_row: i64 = -1;
        let mut max_col: i64 = -1;
        let mut formulas = 0usize;
        for (k, cell) in &self.cells {
            let r = key_row(*k) as i64;
            let c = key_col(*k) as i64;
            if r > max_row {
                max_row = r;
            }
            if c > max_col {
                max_col = c;
            }
            if cell.f.is_some() {
                formulas += 1;
            }
        }
        self.max_row = max_row;
        self.max_col = max_col;
        self.formula_total = formulas;
        self.bounds_dirty = false;
    }

    pub fn get_merge_at(&self, r: u32, c: u32) -> Option<Range> {
        self.merge_index.get(&key(r, c)).copied()
    }

    pub fn add_merge(&mut self, range: Range) {
        let r = norm_range(range);
        if r.is_single() {
            return;
        }
        self.merges.retain(|m| !m.intersects(r));
        self.merges.push(r);
        self.rebuild_merge_index();
    }

    pub fn remove_merge(&mut self, range: Range) {
        let r = norm_range(range);
        let before = self.merges.len();
        self.merges.retain(|m| !m.intersects(r));
        if self.merges.len() != before {
            self.rebuild_merge_index();
        }
    }

    pub fn set_merges(&mut self, merges: Vec<Range>) {
        self.merges = merges.into_iter().map(norm_range).collect();
        self.rebuild_merge_index();
    }

    pub fn rebuild_merge_index(&mut self) {
        self.merge_index.clear();
        for m in &self.merges {
            for r in m.r1..=m.r2 {
                for c in m.c1..=m.c2 {
                    self.merge_index.insert(key(r, c), *m);
                }
            }
        }
    }

    pub fn insert_rows(&mut self, at: u32, count: u32) {
        if count == 0 {
            return;
        }
        let mut next = HashMap::with_capacity(self.cells.len());
        for (k, cell) in self.cells.drain() {
            let r = key_row(k);
            let c = key_col(k);
            let nr = if r >= at { r.saturating_add(count) } else { r };
            next.insert(key(nr, c), cell);
        }
        self.cells = next;
        self.row_axis = clone_axis_shifted(&self.row_axis, at, count, false);
        self.shift_merges(true, at, count, false);
        self.bounds_dirty = true;
    }

    pub fn delete_rows(&mut self, at: u32, count: u32) -> Vec<(u32, u32, Cell)> {
        if count == 0 {
            return Vec::new();
        }
        let mut removed = Vec::new();
        let mut next = HashMap::with_capacity(self.cells.len());
        for (k, cell) in self.cells.drain() {
            let r = key_row(k);
            let c = key_col(k);
            if r < at {
                next.insert(k, cell);
            } else if r >= at + count {
                next.insert(key(r - count, c), cell);
            } else {
                removed.push((r, c, cell));
            }
        }
        self.cells = next;
        self.row_axis = clone_axis_shifted(&self.row_axis, at, count, true);
        self.shift_merges(true, at, count, true);
        self.bounds_dirty = true;
        removed
    }

    pub fn insert_cols(&mut self, at: u32, count: u32) {
        if count == 0 {
            return;
        }
        let mut next = HashMap::with_capacity(self.cells.len());
        for (k, cell) in self.cells.drain() {
            let r = key_row(k);
            let c = key_col(k);
            let nc = if c >= at { c.saturating_add(count) } else { c };
            next.insert(key(r, nc), cell);
        }
        self.cells = next;
        self.col_axis = clone_axis_shifted(&self.col_axis, at, count, false);
        self.shift_merges(false, at, count, false);
        self.bounds_dirty = true;
    }

    pub fn delete_cols(&mut self, at: u32, count: u32) -> Vec<(u32, u32, Cell)> {
        if count == 0 {
            return Vec::new();
        }
        let mut removed = Vec::new();
        let mut next = HashMap::with_capacity(self.cells.len());
        for (k, cell) in self.cells.drain() {
            let r = key_row(k);
            let c = key_col(k);
            if c < at {
                next.insert(k, cell);
            } else if c >= at + count {
                next.insert(key(r, c - count), cell);
            } else {
                removed.push((r, c, cell));
            }
        }
        self.cells = next;
        self.col_axis = clone_axis_shifted(&self.col_axis, at, count, true);
        self.shift_merges(false, at, count, true);
        self.bounds_dirty = true;
        removed
    }

    fn shift_merges(&mut self, is_row: bool, at: u32, count: u32, delete: bool) {
        if self.merges.is_empty() {
            return;
        }
        let mut out = Vec::new();
        for m in &self.merges {
            let mut r1 = m.r1;
            let mut c1 = m.c1;
            let mut r2 = m.r2;
            let mut c2 = m.c2;
            if is_row {
                if delete {
                    if r2 < at {
                        // unchanged
                    } else if r1 >= at + count {
                        r1 -= count;
                        r2 -= count;
                    } else {
                        r1 = r1.min(at);
                        r2 = if r2 >= at + count {
                            r2 - count
                        } else {
                            at.saturating_sub(1)
                        };
                    }
                } else if r1 >= at {
                    r1 += count;
                    r2 += count;
                } else if r1 < at && r2 >= at {
                    r2 += count;
                }
            } else if delete {
                if c2 < at {
                    // unchanged
                } else if c1 >= at + count {
                    c1 -= count;
                    c2 -= count;
                } else {
                    c1 = c1.min(at);
                    c2 = if c2 >= at + count {
                        c2 - count
                    } else {
                        at.saturating_sub(1)
                    };
                }
            } else if c1 >= at {
                c1 += count;
                c2 += count;
            } else if c1 < at && c2 >= at {
                c2 += count;
            }
            if r1 <= r2 && c1 <= c2 && !(r1 == r2 && c1 == c2) {
                let next = Range::new(r1, c1, r2, c2);
                if !out.contains(&next) {
                    out.push(next);
                }
            }
        }
        self.merges = out;
        self.rebuild_merge_index();
    }

    pub fn for_each_in_range<F: FnMut(u32, u32, &Cell)>(&self, range: Range, mut f: F) {
        for (k, cell) in &self.cells {
            let r = key_row(*k);
            if r < range.r1 || r > range.r2 {
                continue;
            }
            let c = key_col(*k);
            if c < range.c1 || c > range.c2 {
                continue;
            }
            f(r, c, cell);
        }
    }

    pub fn is_merged_cell(&self, r: u32, c: u32) -> bool {
        self.merge_index.contains_key(&key(r, c))
    }

    pub fn merge_anchor(&self, r: u32, c: u32) -> (u32, u32) {
        match self.get_merge_at(r, c) {
            Some(m) => (m.r1, m.c1),
            None => (r, c),
        }
    }

    pub fn last_data_row(&mut self) -> u32 {
        self.used_bounds().max_row
    }

    pub fn last_data_col(&mut self) -> u32 {
        self.used_bounds().max_col
    }

    pub fn contains(&self, r: u32, c: u32) -> bool {
        r < MAX_ROWS && c < MAX_COLS
    }
}

fn clone_axis_shifted(axis: &Axis, at: u32, count: u32, delete: bool) -> Axis {
    let mut next = Axis::new(axis.count, axis.default_size, axis.min_size);
    let entries = axis.overrides().iter().filter_map(|(index, size)| {
        if delete {
            if *index < at {
                Some((*index, *size))
            } else if *index >= at + count {
                Some((*index - count, *size))
            } else {
                None
            }
        } else if *index >= at {
            Some((*index + count, *size))
        } else {
            Some((*index, *size))
        }
    });
    next.load(entries);
    next
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::types::CellValue;

    #[test]
    fn sparse_cells_and_bounds() {
        let mut sheet = Sheet::new("s1", "Sheet1");
        assert_eq!(sheet.used_bounds().rows, 0);
        sheet.set_raw(4, 2, Some(Cell::literal(42.0)));
        let bounds = sheet.used_bounds();
        assert_eq!(bounds.max_row, 4);
        assert_eq!(bounds.max_col, 2);
        assert_eq!(bounds.rows, 5);
        assert_eq!(bounds.cols, 3);
        sheet.set_raw(4, 2, None);
        let bounds = sheet.used_bounds();
        assert_eq!(bounds.max_row, 0);
        assert_eq!(bounds.max_col, 0);
    }

    #[test]
    fn shift_rows_and_merges() {
        let mut sheet = Sheet::new("s1", "Sheet1");
        sheet.set_raw(1, 1, Some(Cell::literal(CellValue::Text("x".into()))));
        sheet.add_merge(Range::new(1, 1, 2, 2));
        sheet.insert_rows(1, 2);
        assert!(sheet.get(3, 1).is_some());
        assert_eq!(sheet.merges, vec![Range::new(3, 1, 4, 2)]);
        sheet.delete_rows(1, 2);
        assert!(sheet.get(1, 1).is_some());
        assert_eq!(sheet.merges, vec![Range::new(1, 1, 2, 2)]);
    }
}
