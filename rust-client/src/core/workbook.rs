//! 工作簿：多工作表 + 全局样式表 + 关联。

use crate::core::sheet::Sheet;
use crate::core::style::StyleRegistry;
use crate::core::types::{CellStyle, SheetLink};

#[derive(Clone, Debug)]
pub struct Workbook {
    pub sheets: Vec<Sheet>,
    pub styles: StyleRegistry,
    pub links: Vec<SheetLink>,
    sheet_seq: u64,
    unnamed_seq: u64,
    link_seq: u64,
}

impl Default for Workbook {
    fn default() -> Self {
        Self::new(true)
    }
}

impl Workbook {
    pub fn new(with_default_sheet: bool) -> Self {
        let mut workbook = Self {
            sheets: Vec::new(),
            styles: StyleRegistry::default(),
            links: Vec::new(),
            sheet_seq: 0,
            unnamed_seq: 0,
            link_seq: 0,
        };
        if with_default_sheet {
            workbook.add_sheet(None, None);
        }
        workbook
    }

    pub fn from_sheets(sheets: Vec<Sheet>, styles: StyleRegistry) -> Self {
        let sheet_seq = sheets.len() as u64;
        Self {
            sheets,
            styles,
            links: Vec::new(),
            sheet_seq,
            unnamed_seq: 0,
            link_seq: 0,
        }
    }

    pub fn next_link_id(&mut self) -> String {
        self.link_seq += 1;
        format!("k{}", self.link_seq)
    }

    pub fn add_sheet(&mut self, name: Option<&str>, index: Option<usize>) -> &mut Sheet {
        let sheet_name = self.next_sheet_name(name);
        self.sheet_seq += 1;
        let sheet = Sheet::new(format!("s{}", self.sheet_seq), sheet_name);
        let index = index.unwrap_or(self.sheets.len()).min(self.sheets.len());
        self.sheets.insert(index, sheet);
        self.styles.intern(CellStyle::default());
        &mut self.sheets[index]
    }

    pub fn remove_sheet(&mut self, id: &str) -> bool {
        if self.sheets.len() <= 1 {
            return false;
        }
        let Some(index) = self.sheets.iter().position(|s| s.id == id) else {
            return false;
        };
        self.sheets.remove(index);
        self.links
            .retain(|link| link.a.sheet_id != id && link.b.sheet_id != id);
        true
    }

    pub fn retain_sheets(&mut self, names: &[String]) {
        let keep: std::collections::HashSet<&str> = names.iter().map(String::as_str).collect();
        let kept: Vec<Sheet> = self
            .sheets
            .drain(..)
            .filter(|sheet| keep.contains(sheet.name.as_str()))
            .collect();
        if kept.is_empty() {
            self.sheets.clear();
            self.add_sheet(None, None);
        } else {
            self.sheets = kept;
        }
    }

    pub fn sheet_by_id(&self, id: &str) -> Option<&Sheet> {
        self.sheets.iter().find(|s| s.id == id)
    }

    pub fn sheet_by_id_mut(&mut self, id: &str) -> Option<&mut Sheet> {
        self.sheets.iter_mut().find(|s| s.id == id)
    }

    pub fn sheet_index(&self, id: &str) -> Option<usize> {
        self.sheets.iter().position(|s| s.id == id)
    }

    pub fn next_sheet_name(&mut self, base: Option<&str>) -> String {
        let used: std::collections::HashSet<String> =
            self.sheets.iter().map(|s| s.name.to_lowercase()).collect();
        let mut name = base.unwrap_or("").trim().to_owned();
        if name.is_empty() {
            loop {
                self.unnamed_seq += 1;
                name = format!("工作表{}", self.unnamed_seq);
                if !used.contains(&name.to_lowercase()) {
                    return name;
                }
            }
        }
        name = sanitize_sheet_name(&name);
        if !used.contains(&name.to_lowercase()) {
            return name;
        }
        let mut i = 2;
        loop {
            let candidate = format!("{name} ({i})");
            if !used.contains(&candidate.to_lowercase()) {
                return candidate;
            }
            i += 1;
        }
    }

    pub fn unique_sheet_name(&self, desired: &str, exclude_id: Option<&str>) -> String {
        let used: std::collections::HashSet<String> = self
            .sheets
            .iter()
            .filter(|s| Some(s.id.as_str()) != exclude_id)
            .map(|s| s.name.to_lowercase())
            .collect();
        let base = sanitize_sheet_name(desired);
        let base = if base.is_empty() {
            "工作表".to_owned()
        } else {
            base
        };
        if !used.contains(&base.to_lowercase()) {
            return base;
        }
        let mut i = 2;
        loop {
            let candidate = format!("{base} ({i})");
            if !used.contains(&candidate.to_lowercase()) {
                return candidate;
            }
            i += 1;
        }
    }
}

pub(crate) fn sanitize_sheet_name(name: &str) -> String {
    let mut out = String::new();
    for ch in name.chars() {
        if matches!(ch, '[' | ']' | ':' | '*' | '?' | '/' | '\\') {
            out.push('_');
        } else {
            out.push(ch);
        }
        if out.chars().count() >= 31 {
            break;
        }
    }
    out.trim().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sheet_names_are_unique() {
        let mut wb = Workbook::new(true);
        assert_eq!(wb.sheets[0].name, "工作表1");
        let name = wb.next_sheet_name(Some("Sheet 1"));
        assert_eq!(name, "Sheet 1");
        wb.add_sheet(Some("Sheet 1"), None);
        assert_eq!(wb.next_sheet_name(Some("Sheet 1")), "Sheet 1 (2)");
        assert_eq!(wb.unique_sheet_name("a/b", None), "a_b");
    }
}
