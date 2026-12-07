//! 撤销 / 重做栈。

use std::time::{Duration, Instant};

use crate::core::model::EditorModel;

type ModelAction = Box<dyn FnOnce(&mut EditorModel)>;

pub struct Command {
    pub label: String,
    undo: Option<ModelAction>,
    redo: Option<ModelAction>,
    time: Instant,
    coalesce_key: Option<String>,
}

#[derive(Default)]
pub struct History {
    past: Vec<Command>,
    future: Vec<Command>,
    limit: usize,
}

impl History {
    pub fn new(limit: usize) -> Self {
        Self {
            past: Vec::new(),
            future: Vec::new(),
            limit,
            ..Default::default()
        }
    }

    pub fn can_undo(&self) -> bool {
        !self.past.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.future.is_empty()
    }

    pub fn undo_label(&self) -> Option<&str> {
        self.past.last().map(|c| c.label.as_str())
    }

    pub fn redo_label(&self) -> Option<&str> {
        self.future.last().map(|c| c.label.as_str())
    }

    /// 记录一条已完成的操作。相同 coalesce_key 且 800ms 内合并为一步。
    pub fn push(
        &mut self,
        label: impl Into<String>,
        undo: ModelAction,
        redo: ModelAction,
        coalesce_key: Option<String>,
    ) {
        self.future.clear();
        let now = Instant::now();
        if let Some(key) = &coalesce_key {
            if let Some(last) = self.past.last_mut() {
                if last.coalesce_key.as_deref() == Some(key.as_str())
                    && now.duration_since(last.time) < Duration::from_millis(800)
                {
                    last.redo = Some(redo);
                    last.time = now;
                    return;
                }
            }
        }
        self.past.push(Command {
            label: label.into(),
            undo: Some(undo),
            redo: Some(redo),
            time: now,
            coalesce_key,
        });
        if self.past.len() > self.limit.max(1) {
            self.past.remove(0);
        }
    }

    pub fn undo(&mut self, model: &mut EditorModel) -> Option<String> {
        let mut cmd = self.past.pop()?;
        if let Some(action) = cmd.undo.take() {
            action(model);
        }
        let label = cmd.label.clone();
        cmd.time = Instant::now();
        self.future.push(cmd);
        Some(label)
    }

    pub fn redo(&mut self, model: &mut EditorModel) -> Option<String> {
        let mut cmd = self.future.pop()?;
        if let Some(action) = cmd.redo.take() {
            action(model);
        }
        let label = cmd.label.clone();
        cmd.time = Instant::now();
        self.past.push(cmd);
        Some(label)
    }

    pub fn clear(&mut self) {
        self.past.clear();
        self.future.clear();
    }

    pub fn undo_depth(&self) -> usize {
        self.past.len()
    }

    pub fn redo_depth(&self) -> usize {
        self.future.len()
    }
}
