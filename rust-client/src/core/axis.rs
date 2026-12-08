//! 一维尺寸轴：默认尺寸 + 稀疏覆盖 + 隐藏项 + 二分偏移。

use std::collections::{HashMap, HashSet};

use crate::core::types::clamp;

#[derive(Clone, Debug)]
pub struct Axis {
    pub count: u32,
    pub default_size: f32,
    pub min_size: f32,
    sizes: HashMap<u32, f32>,
    hidden: HashSet<u32>,
    hidden_sorted: Vec<u32>,
    keys: Vec<u32>,
    deltas: Vec<f32>,
    dirty: bool,
}

impl Axis {
    pub fn new(count: u32, default_size: f32, min_size: f32) -> Self {
        Self {
            count,
            default_size,
            min_size,
            sizes: HashMap::new(),
            hidden: HashSet::new(),
            hidden_sorted: Vec::new(),
            keys: Vec::new(),
            deltas: Vec::new(),
            dirty: true,
        }
    }

    pub fn overrides(&self) -> &HashMap<u32, f32> {
        &self.sizes
    }

    pub fn size_count(&self) -> usize {
        self.sizes.len()
    }

    pub fn size(&self, index: u32) -> f32 {
        if self.hidden.contains(&index) {
            return 0.0;
        }
        self.sizes.get(&index).copied().unwrap_or(self.default_size)
    }

    pub fn is_hidden(&self, index: u32) -> bool {
        self.hidden.contains(&index)
    }

    pub fn set_hidden(&mut self, index: u32, hidden: bool) {
        if index >= self.count {
            return;
        }
        if hidden {
            if self.hidden.insert(index) {
                self.dirty = true;
            }
        } else if self.hidden.remove(&index) {
            self.dirty = true;
        }
    }

    pub fn clear_hidden(&mut self) {
        if !self.hidden.is_empty() {
            self.hidden.clear();
            self.dirty = true;
        }
    }

    pub fn hidden_count(&self) -> usize {
        self.hidden.len()
    }

    pub fn next_visible(&mut self, index: u32) -> u32 {
        let current = clamp(index, 0, self.count.saturating_sub(1));
        if !self.hidden.contains(&current) {
            return current;
        }
        self.prepare();
        let keys = self.hidden_sorted.clone();
        let mut lo = 0usize;
        let mut hi = keys.len();
        while lo < hi {
            let mid = (lo + hi) / 2;
            if keys[mid] < current {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        if lo >= keys.len() || keys[lo] != current {
            return current;
        }
        let diff = keys[lo] as i64 - lo as i64;
        let mut low = lo;
        let mut high = keys.len() - 1;
        let mut end = lo;
        while low <= high {
            let mid = (low + high) / 2;
            if keys[mid] as i64 - mid as i64 == diff {
                end = mid;
                low = mid + 1;
            } else if mid == 0 {
                break;
            } else {
                high = mid - 1;
            }
        }
        (keys[end] + 1).min(self.count.saturating_sub(1))
    }

    pub fn prev_visible(&mut self, index: u32) -> u32 {
        let current = clamp(index, 0, self.count.saturating_sub(1));
        if !self.hidden.contains(&current) {
            return current;
        }
        self.prepare();
        let keys = self.hidden_sorted.clone();
        let mut lo = 0usize;
        let mut hi = keys.len();
        while lo < hi {
            let mid = (lo + hi) / 2;
            if keys[mid] <= current {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        if lo == 0 {
            return current;
        }
        let pos = lo - 1;
        if keys[pos] != current {
            return current;
        }
        let diff = keys[pos] as i64 - pos as i64;
        let mut low = 0usize;
        let mut high = pos;
        let mut start = pos;
        while low <= high {
            let mid = (low + high) / 2;
            if keys[mid] as i64 - mid as i64 == diff {
                start = mid;
                if mid == 0 {
                    break;
                }
                high = mid - 1;
            } else {
                low = mid + 1;
            }
        }
        keys[start].saturating_sub(1)
    }

    pub fn has_custom(&self, index: u32) -> bool {
        self.sizes.contains_key(&index)
    }

    pub fn set_size(&mut self, index: u32, size: f32) {
        if !size.is_finite() || index >= self.count {
            return;
        }
        let next = size.round().max(self.min_size);
        if (next - self.default_size).abs() < 0.5 {
            self.sizes.remove(&index);
        } else {
            self.sizes.insert(index, next);
        }
        self.dirty = true;
    }

    pub fn reset_size(&mut self, index: u32) {
        if self.sizes.remove(&index).is_some() {
            self.dirty = true;
        }
    }

    pub fn reset_all(&mut self) {
        self.sizes.clear();
        self.dirty = true;
    }

    /// 重建缓存；所有读取偏移的方法在读取前调用。
    pub fn prepare(&mut self) {
        if !self.dirty {
            return;
        }
        self.hidden_sorted = self.hidden.iter().copied().collect();
        self.hidden_sorted.sort_unstable();

        let mut key_set: HashSet<u32> = self.sizes.keys().copied().collect();
        key_set.extend(self.hidden.iter().copied());
        self.keys = key_set.into_iter().collect();
        self.keys.sort_unstable();

        self.deltas.clear();
        let mut acc = 0.0f32;
        for &index in &self.keys {
            let effective = if self.hidden.contains(&index) {
                0.0
            } else {
                self.sizes.get(&index).copied().unwrap_or(self.default_size)
            };
            acc += effective - self.default_size;
            self.deltas.push(acc);
        }
        self.dirty = false;
    }

    pub fn offset(&mut self, index: u32) -> f32 {
        if index == 0 {
            return 0.0;
        }
        let index = index.min(self.count);
        self.prepare();
        index as f32 * self.default_size + self.delta_before(index)
    }

    fn delta_before(&self, index: u32) -> f32 {
        let mut lo = 0usize;
        let mut hi = self.keys.len();
        while lo < hi {
            let mid = (lo + hi) / 2;
            if self.keys[mid] < index {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        if lo == 0 { 0.0 } else { self.deltas[lo - 1] }
    }

    pub fn total(&mut self) -> f32 {
        self.offset(self.count)
    }

    pub fn index_at(&mut self, px: f32) -> u32 {
        if px <= 0.0 {
            return 0;
        }
        self.prepare();
        let mut lo = 0u32;
        let mut hi = self.count.saturating_sub(1);
        while lo < hi {
            let mid = lo + (hi - lo).div_ceil(2);
            if self.offset(mid) <= px {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        clamp(lo, 0, self.count.saturating_sub(1))
    }

    pub fn overrides_in(&self, start: u32, end: u32) -> Vec<(u32, f32)> {
        let mut out: Vec<(u32, f32)> = self
            .sizes
            .iter()
            .filter(|(k, _)| **k >= start && **k < end)
            .map(|(k, v)| (*k, *v))
            .collect();
        out.sort_unstable_by_key(|(k, _)| *k);
        out
    }

    pub fn load(&mut self, entries: impl IntoIterator<Item = (u32, f32)>) {
        self.sizes.clear();
        for (k, v) in entries {
            if k < self.count && v > 0.0 && v.is_finite() {
                self.sizes.insert(k, v.round().max(self.min_size));
            }
        }
        self.dirty = true;
    }

    pub fn clone_axis(&self) -> Axis {
        let mut axis = Axis::new(self.count, self.default_size, self.min_size);
        axis.sizes = self.sizes.clone();
        axis.hidden = self.hidden.clone();
        axis.dirty = true;
        axis
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offsets_with_overrides() {
        let mut axis = Axis::new(100, 100.0, 20.0);
        axis.set_size(2, 200.0);
        assert_eq!(axis.offset(0), 0.0);
        assert_eq!(axis.offset(1), 100.0);
        assert_eq!(axis.offset(2), 200.0);
        assert_eq!(axis.offset(3), 400.0);
        assert_eq!(axis.index_at(250.0), 2);
        assert_eq!(axis.index_at(399.0), 2);
        assert_eq!(axis.index_at(400.0), 3);
    }

    #[test]
    fn hidden_rows_collapse() {
        let mut axis = Axis::new(10, 20.0, 10.0);
        axis.set_hidden(2, true);
        assert_eq!(axis.size(2), 0.0);
        assert_eq!(axis.offset(3), 40.0);
        assert_eq!(axis.next_visible(2), 3);
        assert_eq!(axis.prev_visible(2), 1);
        axis.set_hidden(3, true);
        assert_eq!(axis.next_visible(2), 4);
        assert_eq!(axis.prev_visible(3), 1);
    }
}
