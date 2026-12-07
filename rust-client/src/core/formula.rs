//! formualizer 适配层。
//!
//! 双数据源策略与 Web 版一致：
//! - 字面值直接存在 Sheet 里，渲染时无需访问公式引擎；
//! - 公式结果由 formualizer 计算并缓存，任意修改后失效；
//! - 大表惰性同步，纯字面值工作簿不会装载进公式引擎。

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use chrono::{NaiveTime, Timelike};
use formualizer::{LiteralValue, Workbook as FzWorkbook};

use crate::core::format::date_to_serial;
use crate::core::sheet::Sheet;
use crate::core::types::{Cell, CellValue, key_col, key_row};

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ComputedCell {
    pub value: Option<CellValue>,
    pub error: Option<String>,
}

struct Inner {
    wb: FzWorkbook,
    registered: HashSet<String>,
    synced: HashSet<String>,
    dirty: HashSet<String>,
    synced_cells: HashMap<String, HashSet<(u32, u32)>>,
    cache: HashMap<(String, u32, u32), ComputedCell>,
}

impl Inner {
    fn new() -> Self {
        Self {
            wb: FzWorkbook::new(),
            registered: HashSet::new(),
            synced: HashSet::new(),
            dirty: HashSet::new(),
            synced_cells: HashMap::new(),
            cache: HashMap::new(),
        }
    }
}

pub struct FormulaEngine {
    inner: RefCell<Inner>,
}

impl Default for FormulaEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl FormulaEngine {
    pub fn new() -> Self {
        Self {
            inner: RefCell::new(Inner::new()),
        }
    }

    pub fn register_sheet(&self, sheet: &Sheet) {
        let mut inner = self.inner.borrow_mut();
        if inner.registered.contains(&sheet.name) {
            return;
        }
        let _ = inner.wb.add_sheet(&sheet.name);
        inner.registered.insert(sheet.name.clone());
        inner.dirty.insert(sheet.name.clone());
        inner.cache.clear();
    }

    pub fn rename_sheet(&self, old: &str, new: &str) {
        let mut inner = self.inner.borrow_mut();
        if !inner.registered.contains(old) {
            return;
        }
        let _ = inner.wb.rename_sheet(old, new);
        inner.registered.remove(old);
        inner.registered.insert(new.to_owned());
        inner.synced.remove(old);
        inner.dirty.remove(old);
        inner.synced_cells.remove(old);
        inner.dirty.insert(new.to_owned());
        inner.cache.clear();
    }

    pub fn unregister_sheet(&self, name: &str) {
        let mut inner = self.inner.borrow_mut();
        inner.registered.remove(name);
        inner.synced.remove(name);
        inner.dirty.remove(name);
        inner.synced_cells.remove(name);
        inner.cache.clear();
    }

    pub fn mark_dirty(&self, sheet: &Sheet) {
        let mut inner = self.inner.borrow_mut();
        inner.dirty.insert(sheet.name.clone());
        inner.synced.remove(&sheet.name);
        inner.cache.clear();
    }

    pub fn mark_all_dirty(&self) {
        let mut inner = self.inner.borrow_mut();
        for name in inner.registered.clone() {
            inner.dirty.insert(name.clone());
            inner.synced.remove(&name);
        }
        inner.cache.clear();
    }

    /// 单格同步（常规编辑路径）。
    pub fn set_cell(&self, sheet: &Sheet, r: u32, c: u32, cell: Option<&Cell>) {
        let mut inner = self.inner.borrow_mut();
        inner.cache.clear();
        if !inner.registered.contains(&sheet.name) || !inner.synced.contains(&sheet.name) {
            inner.dirty.insert(sheet.name.clone());
            inner.synced.remove(&sheet.name);
            return;
        }
        let name = sheet.name.as_str();
        if let Some(cell) = cell {
            if let Some(formula) = &cell.f {
                let _ = inner
                    .wb
                    .set_formula(name, r + 1, c + 1, &format!("={formula}"));
            } else {
                let value = cell
                    .v
                    .as_ref()
                    .map(value_to_literal)
                    .unwrap_or(LiteralValue::Empty);
                let _ = inner.wb.set_value(name, r + 1, c + 1, value);
            }
        } else {
            let _ = inner.wb.set_value(name, r + 1, c + 1, LiteralValue::Empty);
        }
        if let Some(cells) = inner.synced_cells.get_mut(name) {
            cells.insert((r, c));
        }
    }

    /// 确保所有工作表已注册并同步。只在真正需要公式结果时调用。
    pub fn ensure_synced(&self, sheets: &[Sheet]) {
        let mut inner = self.inner.borrow_mut();
        for sheet in sheets {
            if !inner.registered.contains(&sheet.name) {
                let _ = inner.wb.add_sheet(&sheet.name);
                inner.registered.insert(sheet.name.clone());
                inner.dirty.insert(sheet.name.clone());
            }
            if inner.synced.contains(&sheet.name) && !inner.dirty.contains(&sheet.name) {
                continue;
            }
            let name = sheet.name.clone();
            let previous = inner.synced_cells.remove(&name).unwrap_or_default();
            let current: HashSet<(u32, u32)> = sheet
                .cells
                .keys()
                .map(|k| (key_row(*k), key_col(*k)))
                .collect();
            for (r, c) in previous.difference(&current) {
                let _ = inner.wb.set_value(&name, r + 1, c + 1, LiteralValue::Empty);
            }
            for (k, cell) in &sheet.cells {
                let r = key_row(*k);
                let c = key_col(*k);
                if let Some(formula) = &cell.f {
                    let _ = inner
                        .wb
                        .set_formula(&name, r + 1, c + 1, &format!("={formula}"));
                } else {
                    let value = cell
                        .v
                        .as_ref()
                        .map(value_to_literal)
                        .unwrap_or(LiteralValue::Empty);
                    let _ = inner.wb.set_value(&name, r + 1, c + 1, value);
                }
            }
            inner.synced_cells.insert(name.clone(), current);
            inner.synced.insert(name.clone());
            inner.dirty.remove(&name);
        }
        inner.cache.clear();
    }

    pub fn computed(&self, sheet: &Sheet, r: u32, c: u32, cell: Option<&Cell>) -> ComputedCell {
        let Some(cell) = cell else {
            return ComputedCell::default();
        };
        if cell.f.is_none() {
            return ComputedCell {
                value: cell.v.clone(),
                error: None,
            };
        }
        let key = (sheet.name.clone(), r, c);
        {
            let inner = self.inner.borrow();
            if let Some(hit) = inner.cache.get(&key) {
                return hit.clone();
            }
        }
        let mut inner = self.inner.borrow_mut();
        if !inner.synced.contains(&sheet.name) {
            return ComputedCell::default();
        }
        let result = match inner.wb.evaluate_cell(&sheet.name, r + 1, c + 1) {
            Ok(value) => literal_to_computed(value),
            Err(err) => ComputedCell {
                value: None,
                error: Some(format!("#ERROR! {err}")),
            },
        };
        inner.cache.insert(key, result.clone());
        result
    }

    pub fn sheet_has_formula(sheet: &Sheet) -> bool {
        sheet.formula_count() > 0
    }
}

fn value_to_literal(value: &CellValue) -> LiteralValue {
    match value {
        CellValue::Number(n) => LiteralValue::Number(*n),
        CellValue::Text(s) => LiteralValue::Text(s.clone()),
        CellValue::Bool(b) => LiteralValue::Boolean(*b),
    }
}

fn literal_to_computed(value: LiteralValue) -> ComputedCell {
    match value {
        LiteralValue::Empty => ComputedCell::default(),
        LiteralValue::Int(n) => ComputedCell {
            value: Some(CellValue::Number(n as f64)),
            error: None,
        },
        LiteralValue::Number(n) => ComputedCell {
            value: Some(CellValue::Number(n)),
            error: None,
        },
        LiteralValue::Text(text) => ComputedCell {
            value: Some(CellValue::Text(text)),
            error: None,
        },
        LiteralValue::Boolean(b) => ComputedCell {
            value: Some(CellValue::Bool(b)),
            error: None,
        },
        LiteralValue::Date(date) => ComputedCell {
            value: Some(CellValue::Number(date_to_serial(
                date.and_time(NaiveTime::MIN),
            ))),
            error: None,
        },
        LiteralValue::DateTime(dt) => ComputedCell {
            value: Some(CellValue::Number(date_to_serial(dt))),
            error: None,
        },
        LiteralValue::Time(time) => ComputedCell {
            value: Some(CellValue::Number(
                (time.hour() as f64 * 3600.0 + time.minute() as f64 * 60.0 + time.second() as f64)
                    / 86_400.0,
            )),
            error: None,
        },
        LiteralValue::Duration(duration) => ComputedCell {
            value: Some(CellValue::Number(
                duration.num_milliseconds() as f64 / 86_400_000.0,
            )),
            error: None,
        },
        LiteralValue::Error(err) => {
            let text = err.to_string();
            ComputedCell {
                value: None,
                error: Some(if text.starts_with('#') {
                    text
                } else {
                    format!("#{text}")
                }),
            }
        }
        LiteralValue::Array(_) | LiteralValue::Pending => ComputedCell::default(),
    }
}

/// 供测试与未来公式栏使用。
pub fn formula_names(_names: &[&str]) -> Vec<String> {
    Vec::new()
}
