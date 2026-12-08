//! 工作簿级样式注册表：相同样式只存一份。

use std::collections::HashMap;

use crate::core::types::CellStyle;

#[derive(Clone, Debug)]
pub struct StyleRegistry {
    styles: Vec<CellStyle>,
    index: HashMap<CellStyle, u32>,
}

impl Default for StyleRegistry {
    fn default() -> Self {
        let empty = CellStyle::default();
        let mut index = HashMap::new();
        index.insert(empty.clone(), 0);
        Self {
            styles: vec![empty],
            index,
        }
    }
}

impl StyleRegistry {
    pub fn intern(&mut self, style: CellStyle) -> u32 {
        if let Some(id) = self.index.get(&style) {
            return *id;
        }
        let id = self.styles.len() as u32;
        self.styles.push(style.clone());
        self.index.insert(style, id);
        id
    }

    pub fn get(&self, id: Option<u32>) -> &CellStyle {
        match id.and_then(|id| self.styles.get(id as usize)) {
            Some(style) => style,
            None => &self.styles[0],
        }
    }

    pub fn styles(&self) -> &[CellStyle] {
        &self.styles
    }

    pub fn load(&mut self, styles: Vec<CellStyle>) {
        self.styles.clear();
        self.index.clear();
        self.styles.push(CellStyle::default());
        self.index.insert(CellStyle::default(), 0);
        for style in styles {
            self.intern(style);
        }
    }

    pub fn to_vec(&self) -> Vec<CellStyle> {
        self.styles.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::types::StylePatch;

    #[test]
    fn interns_duplicates() {
        let mut registry = StyleRegistry::default();
        let patch = StylePatch {
            bold: Some(true),
            ..Default::default()
        };
        let a = registry.intern(crate::core::types::merge_style(None, &patch));
        let b = registry.intern(crate::core::types::merge_style(None, &patch));
        assert_eq!(a, b);
        assert!(registry.get(Some(a)).bold());
        assert!(registry.get(None).is_empty());
    }
}
