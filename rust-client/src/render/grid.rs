//! 自绘虚拟网格：四象限冻结、选区、表头、滚动条与基础鼠标交互。

use std::collections::HashMap;

use egui::{
    Align2, Color32, CornerRadius, FontFamily, FontId, Painter, Pos2, Rect, Response, Sense,
    Stroke, StrokeKind, Ui, Vec2,
};

use crate::core::format::default_h_align;
use crate::core::model::EditorModel;
use crate::core::types::{
    BorderStyle, CellValue, HAlign, HEADER_HEIGHT, HEADER_WIDTH, MAX_COLS, MAX_ROWS, Pos, Range,
    VAlign, cell_label, clamp, col_label,
};
use crate::render::theme::{GridTheme, parse_hex_color};

const SCROLLBAR: f32 = 12.0;
const MIN_THUMB: f32 = 28.0;
const HEADER_FONT: f32 = 11.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ColRect {
    pub c: u32,
    pub x: f32,
    pub w: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RowRect {
    pub r: u32,
    pub y: f32,
    pub h: f32,
}

#[derive(Clone, Debug)]
pub struct Layout {
    pub rect: Rect,
    pub body: Rect,
    pub left: f32,
    pub top: f32,
    pub freeze_w: f32,
    pub freeze_h: f32,
    pub cols_frozen: Vec<ColRect>,
    pub cols_scroll: Vec<ColRect>,
    pub rows_frozen: Vec<RowRect>,
    pub rows_scroll: Vec<RowRect>,
    pub scroll_x: f32,
    pub scroll_y: f32,
    pub max_scroll_x: f32,
    pub max_scroll_y: f32,
    /// 仅按「已使用内容」计算的最大滚动量；导航到更远单元格时实际上限会临时放宽。
    pub nominal_max_scroll_x: f32,
    pub nominal_max_scroll_y: f32,
    pub zoom: f32,
    pub h_track: Option<Rect>,
    pub h_thumb: Option<Rect>,
    pub v_track: Option<Rect>,
    pub v_thumb: Option<Rect>,
    col_index: HashMap<u32, (f32, f32)>,
    row_index: HashMap<u32, (f32, f32)>,
}

impl Layout {
    pub fn col_at(&self, x: f32) -> Option<u32> {
        self.cols_frozen
            .iter()
            .chain(self.cols_scroll.iter())
            .find(|col| x >= col.x && x < col.x + col.w)
            .map(|col| col.c)
    }

    pub fn row_at(&self, y: f32) -> Option<u32> {
        self.rows_frozen
            .iter()
            .chain(self.rows_scroll.iter())
            .find(|row| y >= row.y && y < row.y + row.h)
            .map(|row| row.r)
    }

    pub fn col_pos(&self, c: u32) -> Option<(f32, f32)> {
        self.col_index.get(&c).copied()
    }

    pub fn row_pos(&self, r: u32) -> Option<(f32, f32)> {
        self.row_index.get(&r).copied()
    }

    pub fn cell_rect(&self, r: u32, c: u32) -> Option<Rect> {
        let (x, w) = self.col_pos(c)?;
        let (y, h) = self.row_pos(r)?;
        Some(Rect::from_min_size(Pos2::new(x, y), Vec2::new(w, h)))
    }

    pub fn range_rect(&self, range: Range) -> Option<Rect> {
        let (x1, _) = self.col_pos(range.c1)?;
        let (y1, _) = self.row_pos(range.r1)?;
        let (x2, w2) = self.col_pos(range.c2)?;
        let (y2, h2) = self.row_pos(range.r2)?;
        Some(Rect::from_min_max(
            Pos2::new(x1, y1),
            Pos2::new(x2 + w2, y2 + h2),
        ))
    }

    fn merge_rect(&self, range: Range) -> Option<Rect> {
        self.range_rect(range)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GridHit {
    Body(u32, u32),
    ColHeader(u32),
    RowHeader(u32),
    Corner,
    HScrollbar,
    VScrollbar,
    Outside,
}

/// 单元格显示文本缓存：拖动 / 滚动时文档版本不变，可直接复用上一帧的格式化结果。
#[derive(Clone)]
struct CachedText {
    rev: u64,
    text: String,
    is_number: bool,
}

/// 缓存条目上限，超出后整体清空，避免长时间滚动后无限增长。
const TEXT_CACHE_LIMIT: usize = 20_000;

#[derive(Clone, Debug)]
pub enum GridAction {
    None,
    StartEdit(Pos),
    ContextMenu(Pos, Pos2),
    /// 拖拽填充柄完成：源区域与扩展目标区域。
    AutoFill {
        source: Range,
        target: Range,
    },
    /// 格式刷拖选完成。
    FormatPaint(Range),
    /// 编辑公式时点选/拖选的引用区域。
    InsertReference(Range),
    /// 编辑中点击其他单元格：提交并移动选区。
    CommitAndSelect(Pos),
    /// 点击表头筛选漏斗。
    FilterMenu(u32, Pos2),
    /// Alt + 点击关联字段。
    LinkNavigate(Pos),
}

impl Default for Layout {
    fn default() -> Self {
        Self {
            rect: Rect::ZERO,
            body: Rect::ZERO,
            left: 0.0,
            top: 0.0,
            freeze_w: 0.0,
            freeze_h: 0.0,
            cols_frozen: Vec::new(),
            cols_scroll: Vec::new(),
            rows_frozen: Vec::new(),
            rows_scroll: Vec::new(),
            scroll_x: 0.0,
            scroll_y: 0.0,
            max_scroll_x: 0.0,
            max_scroll_y: 0.0,
            nominal_max_scroll_x: 0.0,
            nominal_max_scroll_y: 0.0,
            zoom: 1.0,
            h_track: None,
            h_thumb: None,
            v_track: None,
            v_thumb: None,
            col_index: HashMap::new(),
            row_index: HashMap::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum AxisKind {
    Col,
    Row,
}

#[derive(Clone, Debug)]
enum Drag {
    Select,
    ColSelect {
        anchor: u32,
    },
    RowSelect {
        anchor: u32,
    },
    ColResize {
        col: u32,
        /// 框选多列时一起调整的列（包含 col）；只选中一列时就是 [col]。
        cols: Vec<u32>,
        start_x: f32,
        initial: f32,
        size: f32,
    },
    RowResize {
        row: u32,
        /// 框选多行时一起调整的行（包含 row）；只选中一行时就是 [row]。
        rows: Vec<u32>,
        start_y: f32,
        initial: f32,
        size: f32,
    },
    HScroll,
    VScroll,
    Fill {
        source: Range,
        target: Option<Range>,
    },
    Paint,
    FormulaPoint {
        anchor: Pos,
    },
}

pub struct GridState {
    pub scroll_x: f32,
    pub scroll_y: f32,
    /// 键盘 / 名称框跳转到已用内容之外时临时扩展的滚动上限，
    /// 让滚动条长度始终按实际内容计算，而不是按 100 万行空表计算。
    nav_scroll_x: f32,
    nav_scroll_y: f32,
    /// 拖动滚动条时按下的位置相对滑块起点的偏移，避免滑块跳到指针中心。
    h_scroll_grab: f32,
    v_scroll_grab: f32,
    pub zoom: f32,
    pub hover: Option<Pos>,
    hover_resize: Option<(AxisKind, u32)>,
    resize_preview: Option<(AxisKind, u32, f32, String)>,
    pub fill_preview: Option<Range>,
    pub point_range: Option<Range>,
    pub reference_ranges: Vec<Range>,
    /// 点选引用后抑制一次失焦提交，让编辑会话保持。
    pub suppress_commit: bool,
    pub editing_cell: Option<Pos>,
    pub find_cells: Vec<Pos>,
    pub diff_cells: Vec<Pos>,
    pub alt_down: bool,
    drag: Option<Drag>,
    pub last_layout: Layout,
    text_cache: HashMap<(u32, u32), CachedText>,
    text_cache_sheet: Option<String>,
}

impl Default for GridState {
    fn default() -> Self {
        Self {
            scroll_x: 0.0,
            scroll_y: 0.0,
            nav_scroll_x: 0.0,
            nav_scroll_y: 0.0,
            h_scroll_grab: 0.0,
            v_scroll_grab: 0.0,
            zoom: 1.0,
            hover: None,
            hover_resize: None,
            resize_preview: None,
            fill_preview: None,
            point_range: None,
            reference_ranges: Vec::new(),
            suppress_commit: false,
            editing_cell: None,
            find_cells: Vec::new(),
            diff_cells: Vec::new(),
            alt_down: false,
            drag: None,
            last_layout: Layout::default(),
            text_cache: HashMap::new(),
            text_cache_sheet: None,
        }
    }
}

impl GridState {
    pub fn show(
        &mut self,
        ui: &mut Ui,
        model: &mut EditorModel,
        theme: &GridTheme,
        editing: bool,
        formula_editing: bool,
        painting: bool,
    ) -> GridAction {
        let available = ui.available_size();
        let (rect, response) = ui.allocate_exact_size(available, Sense::click_and_drag());
        if !rect.is_positive() {
            return GridAction::None;
        }

        let mut action = GridAction::None;
        self.alt_down = ui.input(|i| i.modifiers.alt);

        if self.text_cache_sheet.as_deref() != Some(model.active_sheet_id.as_str()) {
            self.text_cache.clear();
            self.text_cache_sheet = Some(model.active_sheet_id.clone());
        }

        if response.hovered() && !editing {
            let (wheel, zoom_delta) = ui.input(|i| (i.smooth_scroll_delta(), i.zoom_delta()));
            if (zoom_delta - 1.0).abs() > 0.001 {
                self.zoom = clamp(self.zoom * zoom_delta, 0.5, 2.0);
            } else if wheel != Vec2::ZERO {
                // egui 的滚动增量描述「内容应移动的方向」，而 scroll_x/scroll_y 是视口偏移，
                // 两者方向相反，所以这里要减去。
                self.scroll_x -= wheel.x;
                self.scroll_y -= wheel.y;
            }
        }

        let mut layout = build_layout(
            rect,
            model,
            self.scroll_x,
            self.scroll_y,
            self.zoom,
            self.nav_scroll_x,
            self.nav_scroll_y,
        );
        self.scroll_x = layout.scroll_x;
        self.scroll_y = layout.scroll_y;
        self.settle_nav(&layout);

        if !editing || formula_editing {
            self.handle_pointer(
                ui,
                &response,
                model,
                &layout,
                &mut action,
                editing && formula_editing,
                painting,
            );
            layout = build_layout(
                rect,
                model,
                self.scroll_x,
                self.scroll_y,
                self.zoom,
                self.nav_scroll_x,
                self.nav_scroll_y,
            );
            self.scroll_x = layout.scroll_x;
            self.scroll_y = layout.scroll_y;
            self.settle_nav(&layout);
        } else if response.clicked()
            && let Some(pointer) = response.interact_pointer_pos()
            && let GridHit::Body(r, c) = hit_test(&layout, pointer)
        {
            let pos = model.normalize_pos(r, c);
            if self.editing_cell != Some(pos) {
                action = GridAction::CommitAndSelect(pos);
            }
        }

        self.draw(ui, model, theme, &layout);
        self.last_layout = layout;
        if self.text_cache.len() > TEXT_CACHE_LIMIT {
            self.text_cache.clear();
        }
        action
    }

    pub fn cell_rect(&self, r: u32, c: u32) -> Option<Rect> {
        self.last_layout.cell_rect(r, c)
    }

    /// 滚动回到已用内容范围内后，收起为远距离导航临时扩展的上限。
    fn settle_nav(&mut self, layout: &Layout) {
        if self.scroll_x <= layout.nominal_max_scroll_x {
            self.nav_scroll_x = 0.0;
        }
        if self.scroll_y <= layout.nominal_max_scroll_y {
            self.nav_scroll_y = 0.0;
        }
    }

    /// 将指定单元格滚动到可视区域内。
    pub fn reveal(&mut self, model: &mut EditorModel, r: u32, c: u32) {
        let layout = &self.last_layout;
        if layout.body.width() <= 0.0 || layout.body.height() <= 0.0 {
            return;
        }
        let (mut x, mut y) = (self.scroll_x, self.scroll_y);
        if let Some(rect) = layout.cell_rect(r, c) {
            if rect.left() < layout.body.left() {
                x -= layout.body.left() - rect.left();
            } else if rect.right() > layout.body.right() {
                x += rect.right() - layout.body.right();
            }
            if rect.top() < layout.body.top() {
                y -= layout.body.top() - rect.top();
            } else if rect.bottom() > layout.body.bottom() {
                y += rect.bottom() - layout.body.bottom();
            }
        } else {
            // 目标在当前视口外（尚未布局），直接滚到单元格起点。
            let sheet = model.sheet_mut();
            x = sheet.col_axis.offset(c) * self.zoom;
            y = sheet.row_axis.offset(r) * self.zoom;
        }
        self.scroll_x = x.max(0.0);
        self.scroll_y = y.max(0.0);
        self.nav_scroll_x = self.nav_scroll_x.max(self.scroll_x);
        self.nav_scroll_y = self.nav_scroll_y.max(self.scroll_y);
    }

    #[allow(clippy::too_many_arguments)]
    fn handle_pointer(
        &mut self,
        ui: &mut Ui,
        response: &Response,
        model: &mut EditorModel,
        layout: &Layout,
        action: &mut GridAction,
        formula_editing: bool,
        painting: bool,
    ) {
        let Some(pointer) = response.interact_pointer_pos() else {
            if response.hovered() {
                self.update_hover(ui, model, layout, painting);
            }
            return;
        };
        let hit = hit_test(layout, pointer);

        // 按下即响应（Excel 行为）：单击就能选中单元格 / 整行 / 整列，点滚动条立即跳转。
        // 只靠 drag_started 的话，单击（未产生拖动）会被忽略。
        if ui.input(|i| i.pointer.primary_pressed())
            && response.is_pointer_button_down_on()
            && !formula_editing
            && !painting
        {
            // 点击网格时收回文本焦点，避免公式栏/名称框继续持有键盘，
            // 导致 Ctrl+V、方向键等被输入框吃掉。
            ui.ctx().memory_mut(|memory| memory.stop_text_input());
            self.begin_pointer(ui, model, layout, pointer, hit, action);
        }

        if response.drag_started() {
            if formula_editing && let GridHit::Body(r, c) = hit {
                let pos = model.normalize_pos(r, c);
                self.drag = Some(Drag::FormulaPoint { anchor: pos });
                self.point_range = Some(Range::single(pos.r, pos.c));
                return;
            }
            if painting && let GridHit::Body(r, c) = hit {
                let pos = model.normalize_pos(r, c);
                model.set_selection(pos.r, pos.c, false, false);
                self.drag = Some(Drag::Paint);
                return;
            }
            // 按下时已经分派过一次；同一手势的 drag_started 不能再分派，
            // 否则 Ctrl 多选会把第二块区域重复插入成两个 1×1 范围（区域对比误报尺寸不同）。
            if self.drag.is_none() {
                self.begin_pointer(ui, model, layout, pointer, hit, action);
            }
            return;
        }

        if response.dragged() {
            match self.drag.clone() {
                Some(Drag::Select) => {
                    self.auto_scroll(layout, pointer);
                    if let Some(pos) = cell_at_pointer(layout, pointer) {
                        model.set_selection(pos.r, pos.c, true, false);
                    }
                }
                Some(Drag::Paint) => {
                    self.auto_scroll(layout, pointer);
                    if let Some(pos) = cell_at_pointer(layout, pointer) {
                        model.set_selection(pos.r, pos.c, true, false);
                    }
                }
                Some(Drag::FormulaPoint { anchor }) => {
                    self.auto_scroll(layout, pointer);
                    if let Some(pos) = cell_at_pointer(layout, pointer) {
                        self.point_range =
                            Some(Range::normalized(anchor.r, anchor.c, pos.r, pos.c));
                    }
                }
                Some(Drag::Fill { source, .. }) => {
                    self.auto_scroll(layout, pointer);
                    if let Some(pos) = cell_at_pointer(layout, pointer) {
                        let target = crate::core::fill::fill_target(source, pos.r, pos.c);
                        self.fill_preview = target;
                        self.drag = Some(Drag::Fill { source, target });
                    }
                }
                Some(Drag::ColSelect { anchor }) => {
                    self.auto_scroll_x(layout, pointer.x);
                    let c = layout
                        .col_at(pointer.x)
                        .or_else(|| layout.cols_scroll.last().map(|col| col.c))
                        .unwrap_or(anchor);
                    model.select_cols(anchor.min(c), anchor.max(c));
                }
                Some(Drag::RowSelect { anchor }) => {
                    self.auto_scroll_y(layout, pointer.y);
                    let r = layout
                        .row_at(pointer.y)
                        .or_else(|| layout.rows_scroll.last().map(|row| row.r))
                        .unwrap_or(anchor);
                    model.select_rows(anchor.min(r), anchor.max(r));
                }
                Some(Drag::ColResize {
                    col,
                    cols,
                    start_x,
                    initial,
                    ..
                }) => {
                    self.auto_scroll_x(layout, pointer.x);
                    let size = clamp(
                        (initial + (pointer.x - start_x) / self.zoom).round(),
                        24.0,
                        2000.0,
                    );
                    self.drag = Some(Drag::ColResize {
                        col,
                        cols: cols.clone(),
                        start_x,
                        initial,
                        size,
                    });
                    let x = layout
                        .col_pos(col)
                        .map(|(x, _)| x + size * self.zoom)
                        .unwrap_or(pointer.x);
                    let label = if cols.len() > 1 {
                        format!("{} px · {} 列", size as i32, cols.len())
                    } else {
                        format!("{} px", size as i32)
                    };
                    self.resize_preview = Some((AxisKind::Col, col, x, label));
                }
                Some(Drag::RowResize {
                    row,
                    rows,
                    start_y,
                    initial,
                    ..
                }) => {
                    self.auto_scroll_y(layout, pointer.y);
                    let size = clamp(
                        (initial + (pointer.y - start_y) / self.zoom).round(),
                        18.0,
                        1000.0,
                    );
                    self.drag = Some(Drag::RowResize {
                        row,
                        rows: rows.clone(),
                        start_y,
                        initial,
                        size,
                    });
                    let y = layout
                        .row_pos(row)
                        .map(|(y, _)| y + size * self.zoom)
                        .unwrap_or(pointer.y);
                    let label = if rows.len() > 1 {
                        format!("{} px · {} 行", size as i32, rows.len())
                    } else {
                        format!("{} px", size as i32)
                    };
                    self.resize_preview = Some((AxisKind::Row, row, y, label));
                }
                Some(Drag::HScroll) => self.scroll_from_h(layout, pointer.x),
                Some(Drag::VScroll) => self.scroll_from_v(layout, pointer.y),
                None => {}
            }
            return;
        }

        if response.drag_stopped() {
            if let Some(drag) = self.drag.take() {
                match drag {
                    Drag::ColResize { cols, size, .. } => {
                        model.set_cols_width(&cols, size, false);
                    }
                    Drag::RowResize { rows, size, .. } => {
                        model.set_rows_height(&rows, size, false);
                    }
                    Drag::Fill {
                        source,
                        target: Some(target),
                    } => {
                        *action = GridAction::AutoFill { source, target };
                    }
                    Drag::Paint => {
                        *action = GridAction::FormatPaint(model.primary_range());
                    }
                    Drag::FormulaPoint { .. } => {
                        if let Some(range) = self.point_range.take() {
                            *action = GridAction::InsertReference(range);
                        }
                    }
                    _ => {}
                }
            }
            self.resize_preview = None;
            self.fill_preview = None;
        }

        if formula_editing
            && response.clicked()
            && self.point_range.is_none()
            && let GridHit::Body(r, c) = hit
        {
            let pos = model.normalize_pos(r, c);
            *action = GridAction::InsertReference(Range::single(pos.r, pos.c));
        }

        if painting
            && response.clicked()
            && let GridHit::Body(r, c) = hit
        {
            let pos = model.normalize_pos(r, c);
            model.set_selection(pos.r, pos.c, false, false);
            *action = GridAction::FormatPaint(Range::single(pos.r, pos.c));
        }

        if response.double_clicked() {
            if let GridHit::Body(r, c) = hit {
                *action = GridAction::StartEdit(Pos::new(r, c));
            } else if let Some(col) = col_resize_at(layout, pointer) {
                auto_fit_col(model, col);
            } else if let Some(row) = row_resize_at(layout, pointer) {
                auto_fit_row(model, row);
            }
        }

        if response.secondary_clicked()
            && let GridHit::Body(r, c) = hit
        {
            if !model.is_selected(r, c) {
                model.set_selection(r, c, false, false);
            }
            *action = GridAction::ContextMenu(Pos::new(r, c), Pos2::new(pointer.x, pointer.y));
        }

        if response.hovered() {
            self.update_hover(ui, model, layout, painting);
        }
    }

    /// 按下或开始拖动时的命中分发：滚动条、筛选漏斗、尺寸调整、填充柄、选区。
    fn begin_pointer(
        &mut self,
        ui: &Ui,
        model: &mut EditorModel,
        layout: &Layout,
        pointer: Pos2,
        hit: GridHit,
        action: &mut GridAction,
    ) {
        self.drag = None;
        if hit == GridHit::HScrollbar {
            self.h_scroll_grab = layout.h_thumb.map_or(0.0, |thumb| {
                if pointer.x >= thumb.left() && pointer.x <= thumb.right() {
                    pointer.x - thumb.left()
                } else {
                    thumb.width() / 2.0
                }
            });
            self.drag = Some(Drag::HScroll);
            self.scroll_from_h(layout, pointer.x);
            return;
        }
        if hit == GridHit::VScrollbar {
            self.v_scroll_grab = layout.v_thumb.map_or(0.0, |thumb| {
                if pointer.y >= thumb.top() && pointer.y <= thumb.bottom() {
                    pointer.y - thumb.top()
                } else {
                    thumb.height() / 2.0
                }
            });
            self.drag = Some(Drag::VScroll);
            self.scroll_from_v(layout, pointer.y);
            return;
        }
        // 边界拖拽优先于筛选漏斗：筛选开启时列头右侧也有漏斗，否则拖边界会被误判成打开筛选。
        if let Some(col) = col_resize_at(layout, pointer) {
            let initial = model.sheet().col_axis.size(col);
            let cols = resize_col_targets(model, col);
            self.drag = Some(Drag::ColResize {
                col,
                cols,
                start_x: pointer.x,
                initial,
                size: initial,
            });
            return;
        }
        if let Some(row) = row_resize_at(layout, pointer) {
            let initial = model.sheet().row_axis.size(row);
            let rows = resize_row_targets(model, row);
            self.drag = Some(Drag::RowResize {
                row,
                rows,
                start_y: pointer.y,
                initial,
                size: initial,
            });
            return;
        }
        if let Some(col) = filter_button_at(layout, model, pointer) {
            *action = GridAction::FilterMenu(col, pointer);
            return;
        }
        if let Some(handle) = self.fill_handle_rect(layout, model)
            && handle.expand(2.0).contains(pointer)
        {
            let source = model.primary_range();
            self.drag = Some(Drag::Fill {
                source,
                target: None,
            });
            self.fill_preview = None;
            return;
        }
        self.select_from_hit(ui, model, hit, action);
    }

    fn select_from_hit(
        &mut self,
        ui: &Ui,
        model: &mut EditorModel,
        hit: GridHit,
        action: &mut GridAction,
    ) {
        let modifiers = ui.input(|i| i.modifiers);
        match hit {
            GridHit::Corner => model.select_all(),
            GridHit::ColHeader(c) => {
                if modifiers.shift {
                    let anchor = model.selection.active.c;
                    model.select_cols(anchor.min(c), anchor.max(c));
                } else if modifiers.command {
                    model.select_range(Range::new(0, c, MAX_ROWS - 1, c), true);
                } else {
                    model.select_cols(c, c);
                    self.drag = Some(Drag::ColSelect { anchor: c });
                }
            }
            GridHit::RowHeader(r) => {
                if modifiers.shift {
                    let anchor = model.selection.active.r;
                    model.select_rows(anchor.min(r), anchor.max(r));
                } else if modifiers.command {
                    model.select_range(Range::new(r, 0, r, MAX_COLS - 1), true);
                } else {
                    model.select_rows(r, r);
                    self.drag = Some(Drag::RowSelect { anchor: r });
                }
            }
            GridHit::Body(r, c) => {
                let pos = model.normalize_pos(r, c);
                if modifiers.alt
                    && !model
                        .lookup_links(&model.active_sheet_id, pos.r, pos.c)
                        .is_empty()
                {
                    *action = GridAction::LinkNavigate(pos);
                } else if modifiers.shift {
                    model.set_selection(pos.r, pos.c, true, false);
                } else if modifiers.command {
                    model.set_selection(pos.r, pos.c, false, true);
                } else {
                    model.set_selection(pos.r, pos.c, false, false);
                }
                self.drag = Some(Drag::Select);
            }
            _ => {}
        }
    }

    fn fill_handle_rect(&self, layout: &Layout, model: &EditorModel) -> Option<Rect> {
        if self.editing_cell.is_some() {
            return None;
        }
        let rect = layout.range_rect(model.primary_range())?;
        let center = rect.right_bottom();
        Some(Rect::from_center_size(center, Vec2::splat(7.0)))
    }

    fn auto_scroll(&mut self, layout: &Layout, pointer: Pos2) {
        self.auto_scroll_x(layout, pointer.x);
        self.auto_scroll_y(layout, pointer.y);
    }

    fn auto_scroll_x(&mut self, layout: &Layout, x: f32) {
        let edge = 26.0;
        let step = 24.0;
        if x < layout.body.left() + edge {
            self.scroll_x = (self.scroll_x - step).max(0.0);
        } else if x > layout.body.right() - edge {
            self.scroll_x = (self.scroll_x + step).min(layout.max_scroll_x);
        }
    }

    fn auto_scroll_y(&mut self, layout: &Layout, y: f32) {
        let edge = 26.0;
        let step = 24.0;
        if y < layout.body.top() + edge {
            self.scroll_y = (self.scroll_y - step).max(0.0);
        } else if y > layout.body.bottom() - edge {
            self.scroll_y = (self.scroll_y + step).min(layout.max_scroll_y);
        }
    }

    fn update_hover(&mut self, ui: &mut Ui, model: &EditorModel, layout: &Layout, painting: bool) {
        let Some(pointer) = ui.input(|i| i.pointer.hover_pos()) else {
            self.hover = None;
            self.hover_resize = None;
            return;
        };
        if let Some(col) = col_resize_at(layout, pointer) {
            self.hover_resize = Some((AxisKind::Col, col));
            ui.ctx().set_cursor_icon(egui::CursorIcon::ResizeHorizontal);
            self.hover = None;
            return;
        }
        if let Some(row) = row_resize_at(layout, pointer) {
            self.hover_resize = Some((AxisKind::Row, row));
            ui.ctx().set_cursor_icon(egui::CursorIcon::ResizeVertical);
            self.hover = None;
            return;
        }
        if filter_button_at(layout, model, pointer).is_some() {
            self.hover_resize = None;
            self.hover = None;
            ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
            return;
        }
        self.hover_resize = None;
        match hit_test(layout, pointer) {
            GridHit::Body(r, c) => {
                self.hover = Some(Pos::new(r, c));
                let pos = model.normalize_pos(r, c);
                let linked = ui.input(|i| i.modifiers.alt)
                    && !model
                        .lookup_links(&model.active_sheet_id, pos.r, pos.c)
                        .is_empty();
                let on_handle = self
                    .fill_handle_rect(layout, model)
                    .is_some_and(|rect| rect.expand(2.0).contains(pointer));
                ui.ctx().set_cursor_icon(if linked {
                    egui::CursorIcon::PointingHand
                } else if on_handle || painting {
                    egui::CursorIcon::Crosshair
                } else {
                    egui::CursorIcon::Default
                });
            }
            GridHit::ColHeader(_) | GridHit::RowHeader(_) => {
                self.hover = None;
                ui.ctx().set_cursor_icon(egui::CursorIcon::Default);
            }
            _ => {
                self.hover = None;
            }
        }
    }

    fn scroll_from_h(&mut self, layout: &Layout, x: f32) {
        let (Some(track), Some(thumb)) = (layout.h_track, layout.h_thumb) else {
            return;
        };
        let span = track.width() - thumb.width();
        if span <= 0.0 {
            return;
        }
        let ratio = clamp((x - track.left() - self.h_scroll_grab) / span, 0.0, 1.0);
        self.scroll_x = ratio * layout.max_scroll_x;
    }

    fn scroll_from_v(&mut self, layout: &Layout, y: f32) {
        let (Some(track), Some(thumb)) = (layout.v_track, layout.v_thumb) else {
            return;
        };
        let span = track.height() - thumb.height();
        if span <= 0.0 {
            return;
        }
        let ratio = clamp((y - track.top() - self.v_scroll_grab) / span, 0.0, 1.0);
        self.scroll_y = ratio * layout.max_scroll_y;
    }

    fn draw(&mut self, ui: &Ui, model: &EditorModel, theme: &GridTheme, layout: &Layout) {
        let painter = ui.painter_at(layout.rect);
        painter.rect_filled(layout.rect, CornerRadius::ZERO, theme.background);

        let clips = [
            Rect::from_min_max(
                Pos2::new(layout.left + layout.freeze_w, layout.top + layout.freeze_h),
                layout.rect.max,
            ),
            Rect::from_min_max(
                Pos2::new(layout.left + layout.freeze_w, layout.top),
                Pos2::new(layout.rect.right(), layout.top + layout.freeze_h),
            ),
            Rect::from_min_max(
                Pos2::new(layout.left, layout.top + layout.freeze_h),
                Pos2::new(layout.left + layout.freeze_w, layout.rect.bottom()),
            ),
            Rect::from_min_max(
                Pos2::new(layout.left, layout.top),
                Pos2::new(layout.left + layout.freeze_w, layout.top + layout.freeze_h),
            ),
        ];
        let row_sets = [
            (&layout.rows_scroll, &layout.cols_scroll, clips[0]),
            (&layout.rows_frozen, &layout.cols_scroll, clips[1]),
            (&layout.rows_scroll, &layout.cols_frozen, clips[2]),
            (&layout.rows_frozen, &layout.cols_frozen, clips[3]),
        ];

        let revision = model.doc_revision;
        for (rows, cols, clip) in row_sets {
            if clip.width() > 0.0 && clip.height() > 0.0 {
                draw_quadrant(
                    &painter.with_clip_rect(clip),
                    rows,
                    cols,
                    model,
                    theme,
                    layout,
                    self.editing_cell,
                    &mut self.text_cache,
                    revision,
                );
            }
        }

        self.draw_freeze_lines(&painter, theme, layout);
        self.draw_selection(&painter, model, theme, layout);
        self.draw_headers(&painter, model, theme, layout);
        self.draw_scrollbars(&painter, theme, layout);
        self.draw_resize_preview(&painter, theme, layout);
    }

    fn draw_freeze_lines(&self, painter: &Painter, theme: &GridTheme, layout: &Layout) {
        let sheet_freeze_cols = {
            // 由 layout 冻结宽度反推是否启用；宽度为 0 时不画。
            layout.freeze_w > 0.5
        };
        if sheet_freeze_cols {
            let x = (layout.left + layout.freeze_w).round() + 0.5;
            painter.line_segment(
                [Pos2::new(x, layout.top), Pos2::new(x, layout.rect.bottom())],
                Stroke::new(1.0, theme.freeze_line),
            );
        }
        if layout.freeze_h > 0.5 {
            let y = (layout.top + layout.freeze_h).round() + 0.5;
            painter.line_segment(
                [Pos2::new(layout.left, y), Pos2::new(layout.rect.right(), y)],
                Stroke::new(1.0, theme.freeze_line),
            );
        }
    }

    fn draw_selection(
        &self,
        painter: &Painter,
        model: &EditorModel,
        theme: &GridTheme,
        layout: &Layout,
    ) {
        let selection = &model.selection;
        let body_clip = layout.body;
        let painter = painter.with_clip_rect(body_clip);
        for range in &selection.ranges {
            for row in layout.rows_frozen.iter().chain(layout.rows_scroll.iter()) {
                if row.r < range.r1 || row.r > range.r2 {
                    continue;
                }
                for col in layout.cols_frozen.iter().chain(layout.cols_scroll.iter()) {
                    if col.c < range.c1 || col.c > range.c2 {
                        continue;
                    }
                    let rect =
                        Rect::from_min_size(Pos2::new(col.x, row.y), Vec2::new(col.w, row.h));
                    if rect.intersects(body_clip) {
                        painter.rect_filled(rect, CornerRadius::ZERO, theme.selection_fill);
                    }
                }
            }
        }

        for range in &selection.ranges {
            for row in layout.rows_frozen.iter().chain(layout.rows_scroll.iter()) {
                if row.r < range.r1 || row.r > range.r2 {
                    continue;
                }
                for col in layout.cols_frozen.iter().chain(layout.cols_scroll.iter()) {
                    if col.c < range.c1 || col.c > range.c2 {
                        continue;
                    }
                    let rect =
                        Rect::from_min_size(Pos2::new(col.x, row.y), Vec2::new(col.w, row.h));
                    if !rect.intersects(body_clip) {
                        continue;
                    }
                    let stroke = Stroke::new(1.0, theme.selection_border);
                    let p = painter.clone();
                    if row.r == range.r1 || !model.is_selected(row.r.saturating_sub(1), col.c) {
                        p.line_segment([rect.left_top(), rect.right_top()], stroke);
                    }
                    if row.r == range.r2 || !model.is_selected(row.r.saturating_add(1), col.c) {
                        p.line_segment([rect.left_bottom(), rect.right_bottom()], stroke);
                    }
                    if col.c == range.c1 || !model.is_selected(row.r, col.c.saturating_sub(1)) {
                        p.line_segment([rect.left_top(), rect.left_bottom()], stroke);
                    }
                    if col.c == range.c2 || !model.is_selected(row.r, col.c.saturating_add(1)) {
                        p.line_segment([rect.right_top(), rect.right_bottom()], stroke);
                    }
                }
            }
        }

        let active_rect = model
            .sheet()
            .get_merge_at(selection.active.r, selection.active.c)
            .and_then(|merge| layout.merge_rect(merge))
            .or_else(|| layout.cell_rect(selection.active.r, selection.active.c));
        if let Some(rect) = active_rect {
            painter.rect_stroke(
                rect,
                CornerRadius::ZERO,
                Stroke::new(2.0, theme.active_border),
                StrokeKind::Inside,
            );
        }

        for range in &self.reference_ranges {
            if let Some(rect) = layout.range_rect(*range) {
                painter.rect_filled(rect, CornerRadius::ZERO, theme.selection_fill);
                painter.rect_stroke(
                    rect,
                    CornerRadius::ZERO,
                    Stroke::new(1.0, theme.selection_border),
                    StrokeKind::Inside,
                );
            }
        }
        if let Some(range) = self.point_range
            && let Some(rect) = layout.range_rect(range)
        {
            painter.rect_filled(rect, CornerRadius::ZERO, theme.selection_fill);
            painter.rect_stroke(
                rect,
                CornerRadius::ZERO,
                Stroke::new(2.0, theme.active_border),
                StrokeKind::Inside,
            );
        }
        if let Some(range) = self.fill_preview
            && let Some(rect) = layout.range_rect(range)
        {
            painter.rect_filled(rect, CornerRadius::ZERO, theme.selection_fill);
            painter.rect_stroke(
                rect,
                CornerRadius::ZERO,
                Stroke::new(1.0, theme.selection_border),
                StrokeKind::Inside,
            );
        }
        for pos in &self.find_cells {
            if let Some(rect) = layout.cell_rect(pos.r, pos.c) {
                painter.rect_filled(rect, CornerRadius::ZERO, theme.selection_fill);
                painter.rect_stroke(
                    rect,
                    CornerRadius::ZERO,
                    Stroke::new(1.0, theme.handle),
                    StrokeKind::Inside,
                );
            }
        }
        for pos in &self.diff_cells {
            if let Some(rect) = layout.cell_rect(pos.r, pos.c) {
                painter.rect_stroke(
                    rect,
                    CornerRadius::ZERO,
                    Stroke::new(2.0, theme.active_border),
                    StrokeKind::Inside,
                );
            }
        }
        if let Some(handle) = self.fill_handle_rect(layout, model) {
            painter.rect_filled(handle, CornerRadius::ZERO, theme.handle);
            painter.rect_stroke(
                handle,
                CornerRadius::ZERO,
                Stroke::new(1.0, theme.handle_border),
                StrokeKind::Inside,
            );
        }
    }

    fn draw_headers(
        &self,
        painter: &Painter,
        model: &EditorModel,
        theme: &GridTheme,
        layout: &Layout,
    ) {
        let header =
            Rect::from_min_max(layout.rect.min, Pos2::new(layout.rect.right(), layout.top));
        painter.rect_filled(header, CornerRadius::ZERO, theme.header_bg);
        let left_header = Rect::from_min_max(
            Pos2::new(layout.rect.left(), layout.top),
            Pos2::new(layout.left, layout.rect.bottom()),
        );
        painter.rect_filled(left_header, CornerRadius::ZERO, theme.header_bg);
        let corner = Rect::from_min_max(layout.rect.min, Pos2::new(layout.left, layout.top));
        painter.rect_filled(corner, CornerRadius::ZERO, theme.header_bg);

        let font = FontId::new(HEADER_FONT, FontFamily::Name("grid-regular".into()));
        let selection = &model.selection;
        for col in layout.cols_frozen.iter().chain(layout.cols_scroll.iter()) {
            let active = selection.ranges.iter().any(|range| {
                range.c1 <= col.c && range.c2 >= col.c && range.r1 == 0 && range.r2 >= MAX_ROWS - 1
            });
            let bg = if active {
                theme.header_active_bg
            } else {
                theme.header_bg
            };
            let rect = Rect::from_min_max(
                Pos2::new(col.x, layout.rect.top()),
                Pos2::new(col.x + col.w, layout.top),
            );
            painter.rect_filled(rect, CornerRadius::ZERO, bg);
            let linked = model.workbook.links.iter().any(|link| {
                (link.a.sheet_id == model.active_sheet_id && link.a.col == col.c)
                    || (link.b.sheet_id == model.active_sheet_id && link.b.col == col.c)
            });
            let in_filter = model.sheet().filter_column_enabled(col.c);
            let text_color = if active {
                theme.header_active_text
            } else {
                theme.header_text
            };
            // 和 Web 一致：有筛选/关联图标时把列字母向左让位，避免重叠。
            let shift = (if in_filter { 5.0 } else { 0.0 }) + (if linked { 6.0 } else { 0.0 });
            painter.text(
                Pos2::new(rect.center().x - shift, rect.center().y),
                Align2::CENTER_CENTER,
                col_label(col.c),
                font.clone(),
                text_color,
            );
            painter.line_segment(
                [rect.left_top(), rect.left_bottom()],
                Stroke::new(1.0, theme.header_border),
            );
            if linked {
                painter.text(
                    Pos2::new(
                        rect.right() - if in_filter { 26.0 } else { 13.0 },
                        rect.center().y,
                    ),
                    Align2::CENTER_CENTER,
                    egui_phosphor::regular::LINK,
                    FontId::new(9.0, FontFamily::Proportional),
                    text_color,
                );
            }
            if in_filter {
                let has_condition = model.sheet().filter_conditions.contains_key(&col.c);
                painter.text(
                    Pos2::new(rect.right() - 11.0, rect.center().y),
                    Align2::CENTER_CENTER,
                    egui_phosphor::regular::FUNNEL,
                    FontId::new(10.0, FontFamily::Proportional),
                    if has_condition {
                        theme.selection_border
                    } else {
                        theme.header_text
                    },
                );
            }
        }

        for row in layout.rows_frozen.iter().chain(layout.rows_scroll.iter()) {
            let active = selection.ranges.iter().any(|range| {
                range.r1 <= row.r && range.r2 >= row.r && range.c1 == 0 && range.c2 >= MAX_COLS - 1
            });
            let bg = if active {
                theme.header_active_bg
            } else {
                theme.header_bg
            };
            let rect = Rect::from_min_max(
                Pos2::new(layout.rect.left(), row.y),
                Pos2::new(layout.left, row.y + row.h),
            );
            painter.rect_filled(rect, CornerRadius::ZERO, bg);
            painter.text(
                rect.center(),
                Align2::CENTER_CENTER,
                (row.r + 1).to_string(),
                font.clone(),
                if active {
                    theme.header_active_text
                } else {
                    theme.header_text
                },
            );
            painter.line_segment(
                [rect.left_top(), rect.right_top()],
                Stroke::new(1.0, theme.header_border),
            );
        }

        painter.line_segment(
            [
                Pos2::new(layout.left, layout.rect.top()),
                Pos2::new(layout.left, layout.rect.bottom()),
            ],
            Stroke::new(1.0, theme.header_border),
        );
        painter.line_segment(
            [
                Pos2::new(layout.rect.left(), layout.top),
                Pos2::new(layout.rect.right(), layout.top),
            ],
            Stroke::new(1.0, theme.header_border),
        );
    }

    fn draw_scrollbars(&self, painter: &Painter, theme: &GridTheme, layout: &Layout) {
        if let (Some(track), Some(thumb)) = (layout.h_track, layout.h_thumb) {
            painter.rect_filled(track, CornerRadius::same(4), theme.scroll_track);
            painter.rect_filled(thumb, CornerRadius::same(4), theme.scroll_thumb);
        }
        if let (Some(track), Some(thumb)) = (layout.v_track, layout.v_thumb) {
            painter.rect_filled(track, CornerRadius::same(4), theme.scroll_track);
            painter.rect_filled(thumb, CornerRadius::same(4), theme.scroll_thumb);
        }
    }

    fn draw_resize_preview(&self, painter: &Painter, theme: &GridTheme, layout: &Layout) {
        let Some((axis, _index, pos, ref label)) = self.resize_preview else {
            return;
        };
        match axis {
            AxisKind::Col => {
                painter.line_segment(
                    [
                        Pos2::new(pos, layout.top),
                        Pos2::new(pos, layout.rect.bottom()),
                    ],
                    Stroke::new(2.0, theme.active_border),
                );
                painter.text(
                    Pos2::new(pos + 4.0, layout.top + 4.0),
                    Align2::LEFT_TOP,
                    label,
                    FontId::new(11.0, FontFamily::Proportional),
                    theme.text,
                );
            }
            AxisKind::Row => {
                painter.line_segment(
                    [
                        Pos2::new(layout.left, pos),
                        Pos2::new(layout.rect.right(), pos),
                    ],
                    Stroke::new(2.0, theme.active_border),
                );
                painter.text(
                    Pos2::new(layout.left + 4.0, pos - 16.0),
                    Align2::LEFT_TOP,
                    label,
                    FontId::new(11.0, FontFamily::Proportional),
                    theme.text,
                );
            }
        }
    }
}

fn build_layout(
    rect: Rect,
    model: &mut EditorModel,
    scroll_x: f32,
    scroll_y: f32,
    zoom: f32,
    nav_scroll_x: f32,
    nav_scroll_y: f32,
) -> Layout {
    // 滚动范围按已使用内容计算（对齐 Web）：否则 100 万行空表会让滚动条永远只有几个像素，
    // 轻轻一拖就跳过上千行。
    let (used_max_row, used_max_col) = model.used_bounds_for_autofit();
    let sheet = model.sheet_mut();
    let freeze_cols = sheet.freeze_cols;
    let freeze_rows = sheet.freeze_rows;
    let left = rect.left() + HEADER_WIDTH;
    let top = rect.top() + HEADER_HEIGHT;
    let body = Rect::from_min_max(Pos2::new(left, top), rect.max);

    let freeze_w = sheet.col_axis.offset(freeze_cols) * zoom;
    let freeze_h = sheet.row_axis.offset(freeze_rows) * zoom;
    let content_w = sheet.col_axis.offset((used_max_col + 1).min(MAX_COLS)) * zoom;
    let content_h = sheet.row_axis.offset((used_max_row + 1).min(MAX_ROWS)) * zoom;
    // Excel 风格：滚动条始终存在，并在已用内容后保留一段空白可滚动区，
    // 这样小表也能继续向下/向右滚动添加数据，同时滚动条长度仍随内容变化。
    let buffer_w = sheet.col_axis.default_size * 24.0 * zoom;
    let buffer_h = sheet.row_axis.default_size * 80.0 * zoom;
    let content_w = (content_w + buffer_w).max(body.width() + 240.0);
    let content_h = (content_h + buffer_h).max(body.height() + 240.0);
    let nominal_max_scroll_x = (content_w - body.width()).max(0.0);
    let nominal_max_scroll_y = (content_h - body.height()).max(0.0);
    let max_scroll_x = nominal_max_scroll_x.max(nav_scroll_x);
    let max_scroll_y = nominal_max_scroll_y.max(nav_scroll_y);
    let scroll_x = clamp(scroll_x, 0.0, max_scroll_x);
    let scroll_y = clamp(scroll_y, 0.0, max_scroll_y);

    let mut cols_frozen = Vec::new();
    let mut cols_scroll = Vec::new();
    let mut col_index = HashMap::new();
    for c in 0..freeze_cols {
        let w = sheet.col_axis.size(c) * zoom;
        if w <= 0.0 {
            continue;
        }
        let x = left + sheet.col_axis.offset(c) * zoom;
        if x > rect.right() {
            break;
        }
        cols_frozen.push(ColRect { c, x, w });
        col_index.insert(c, (x, w));
    }
    let freeze_offset_x = sheet.col_axis.offset(freeze_cols);
    let frozen_edge = left + freeze_offset_x * zoom;
    let start_col = sheet.col_axis.index_at(freeze_offset_x + scroll_x / zoom);
    let mut c = start_col.max(freeze_cols);
    while c < MAX_COLS {
        if sheet.col_axis.size(c) <= 0.0 {
            let next = sheet.col_axis.next_visible(c);
            if next <= c {
                break;
            }
            c = next;
        }
        let x = left + sheet.col_axis.offset(c) * zoom - scroll_x;
        let w = sheet.col_axis.size(c) * zoom;
        if x > rect.right() {
            break;
        }
        if x + w > frozen_edge + 0.5 {
            cols_scroll.push(ColRect { c, x, w });
            col_index.insert(c, (x, w));
        }
        c += 1;
    }

    let mut rows_frozen = Vec::new();
    let mut rows_scroll = Vec::new();
    let mut row_index = HashMap::new();
    for r in 0..freeze_rows {
        let h = sheet.row_axis.size(r) * zoom;
        if h <= 0.0 {
            continue;
        }
        let y = top + sheet.row_axis.offset(r) * zoom;
        if y > rect.bottom() {
            break;
        }
        rows_frozen.push(RowRect { r, y, h });
        row_index.insert(r, (y, h));
    }
    let freeze_offset_y = sheet.row_axis.offset(freeze_rows);
    let frozen_edge_y = top + freeze_offset_y * zoom;
    let start_row = sheet.row_axis.index_at(freeze_offset_y + scroll_y / zoom);
    let mut r = start_row.max(freeze_rows);
    while r < MAX_ROWS {
        if sheet.row_axis.size(r) <= 0.0 {
            let next = sheet.row_axis.next_visible(r);
            if next <= r {
                break;
            }
            r = next;
        }
        let y = top + sheet.row_axis.offset(r) * zoom - scroll_y;
        let h = sheet.row_axis.size(r) * zoom;
        if y > rect.bottom() {
            break;
        }
        if y + h > frozen_edge_y + 0.5 {
            rows_scroll.push(RowRect { r, y, h });
            row_index.insert(r, (y, h));
        }
        r += 1;
    }

    let h_track_rect = Rect::from_min_max(
        Pos2::new(left, rect.bottom() - SCROLLBAR),
        Pos2::new(rect.right() - SCROLLBAR, rect.bottom()),
    );
    let v_track_rect = Rect::from_min_max(
        Pos2::new(rect.right() - SCROLLBAR, top),
        Pos2::new(rect.right(), rect.bottom() - SCROLLBAR),
    );
    let (h_track, h_thumb) = if max_scroll_x > 0.0 {
        let content = (content_w - freeze_w).max(1.0);
        let ratio = clamp(h_track_rect.width() / content, 0.0, 1.0);
        let thumb_w = (h_track_rect.width() * ratio)
            .max(MIN_THUMB)
            .min(h_track_rect.width());
        let span = h_track_rect.width() - thumb_w;
        let thumb_x = h_track_rect.left()
            + if max_scroll_x > 0.0 {
                (scroll_x / max_scroll_x) * span
            } else {
                0.0
            };
        (
            Some(h_track_rect),
            Some(Rect::from_min_max(
                Pos2::new(thumb_x, h_track_rect.top()),
                Pos2::new(thumb_x + thumb_w, h_track_rect.bottom()),
            )),
        )
    } else {
        (None, None)
    };
    let (v_track, v_thumb) = if max_scroll_y > 0.0 {
        let content = (content_h - freeze_h).max(1.0);
        let ratio = clamp(v_track_rect.height() / content, 0.0, 1.0);
        let thumb_h = (v_track_rect.height() * ratio)
            .max(MIN_THUMB)
            .min(v_track_rect.height());
        let span = v_track_rect.height() - thumb_h;
        let thumb_y = v_track_rect.top()
            + if max_scroll_y > 0.0 {
                (scroll_y / max_scroll_y) * span
            } else {
                0.0
            };
        (
            Some(v_track_rect),
            Some(Rect::from_min_max(
                Pos2::new(v_track_rect.left(), thumb_y),
                Pos2::new(v_track_rect.right(), thumb_y + thumb_h),
            )),
        )
    } else {
        (None, None)
    };

    Layout {
        rect,
        body,
        left,
        top,
        freeze_w,
        freeze_h,
        cols_frozen,
        cols_scroll,
        rows_frozen,
        rows_scroll,
        scroll_x,
        scroll_y,
        max_scroll_x,
        max_scroll_y,
        nominal_max_scroll_x,
        nominal_max_scroll_y,
        zoom,
        h_track,
        h_thumb,
        v_track,
        v_thumb,
        col_index,
        row_index,
    }
}

fn hit_test(layout: &Layout, pos: Pos2) -> GridHit {
    if !layout.rect.contains(pos) {
        return GridHit::Outside;
    }
    if pos.x < layout.left && pos.y < layout.top {
        return GridHit::Corner;
    }
    if pos.y < layout.top {
        return layout
            .col_at(pos.x)
            .map(GridHit::ColHeader)
            .unwrap_or(GridHit::Outside);
    }
    if pos.x < layout.left {
        return layout
            .row_at(pos.y)
            .map(GridHit::RowHeader)
            .unwrap_or(GridHit::Outside);
    }
    if let Some(track) = layout.h_track
        && track.contains(pos)
    {
        return GridHit::HScrollbar;
    }
    if let Some(track) = layout.v_track
        && track.contains(pos)
    {
        return GridHit::VScrollbar;
    }
    match (layout.row_at(pos.y), layout.col_at(pos.x)) {
        (Some(r), Some(c)) => GridHit::Body(r, c),
        _ => GridHit::Outside,
    }
}

fn cell_at_pointer(layout: &Layout, pointer: Pos2) -> Option<Pos> {
    if layout.body.width() <= 0.0 || layout.body.height() <= 0.0 {
        return None;
    }
    let x = clamp(
        pointer.x,
        layout.body.left(),
        (layout.body.right() - 1.0).max(layout.body.left()),
    );
    let y = clamp(
        pointer.y,
        layout.body.top(),
        (layout.body.bottom() - 1.0).max(layout.body.top()),
    );
    let c = layout.col_at(x)?;
    let r = layout.row_at(y)?;
    Some(Pos::new(r, c))
}

fn filter_button_at(layout: &Layout, model: &EditorModel, pos: Pos2) -> Option<u32> {
    if pos.y >= layout.top || pos.y < layout.rect.top() || pos.x < layout.left {
        return None;
    }
    let c = layout.col_at(pos.x)?;
    let filter = model.sheet().filter_range?;
    if !model.sheet().filter_column_enabled(c) {
        return None;
    }
    if c < filter.c1 || c > filter.c2 {
        return None;
    }
    let (x, w) = layout.col_pos(c)?;
    let header_h = layout.top - layout.rect.top();
    let button = Rect::from_min_max(
        Pos2::new(x + w - 23.0, layout.rect.top()),
        Pos2::new(x + w - 3.0, layout.rect.top() + header_h),
    );
    button.contains(pos).then_some(c)
}

fn auto_fit_row(model: &mut EditorModel, row: u32) {
    let (_, max_col) = model.used_bounds_for_autofit();
    let mut lines = 1usize;
    for c in 0..=max_col.min(160) {
        let text = model.display_text(model.sheet(), row, c);
        if text.is_empty() {
            continue;
        }
        let style = model.style_of(model.sheet(), row, c).clone();
        let width = model.sheet().col_axis.size(c).max(24.0);
        let char_width = if style.font_size() >= 16 { 10.0 } else { 7.0 };
        let per_line = ((width - 10.0) / char_width).max(1.0) as usize;
        let estimated = text.chars().count().div_ceil(per_line).max(1);
        if style.wrap() {
            lines = lines.max(estimated);
        }
    }
    let height = (lines as f32 * (model.style_of(model.sheet(), row, 0).font_size() as f32 * 1.35)
        + 8.0)
        .max(18.0);
    model.set_row_height(row, height.min(1000.0), true);
}

fn col_resize_at(layout: &Layout, pos: Pos2) -> Option<u32> {
    if pos.y > layout.top || pos.x < layout.left {
        return None;
    }
    for col in layout.cols_frozen.iter().chain(layout.cols_scroll.iter()) {
        // 加宽到 6px：太窄时拖动边界很容易被识别成整列选择。
        if (pos.x - (col.x + col.w)).abs() <= 6.0 {
            return Some(col.c);
        }
    }
    None
}

fn row_resize_at(layout: &Layout, pos: Pos2) -> Option<u32> {
    if pos.x > layout.left || pos.y < layout.top {
        return None;
    }
    for row in layout.rows_frozen.iter().chain(layout.rows_scroll.iter()) {
        if (pos.y - (row.y + row.h)).abs() <= 6.0 {
            return Some(row.r);
        }
    }
    None
}

/// 框选整列后拖动列宽：返回一起调整的列；否则只调整被拖的那一列。
fn resize_col_targets(model: &EditorModel, col: u32) -> Vec<u32> {
    let mut cols = Vec::new();
    for range in &model.selection.ranges {
        if range.r1 == 0 && range.r2 == MAX_ROWS - 1 {
            cols.extend(range.c1..=range.c2);
        }
    }
    cols.sort_unstable();
    cols.dedup();
    if cols.contains(&col) { cols } else { vec![col] }
}

/// 框选整行后拖动行高：返回一起调整的行；否则只调整被拖的那一行。
fn resize_row_targets(model: &EditorModel, row: u32) -> Vec<u32> {
    let mut rows = Vec::new();
    for range in &model.selection.ranges {
        if range.c1 == 0 && range.c2 == MAX_COLS - 1 {
            rows.extend(range.r1..=range.r2);
        }
    }
    rows.sort_unstable();
    rows.dedup();
    if rows.contains(&row) { rows } else { vec![row] }
}

fn auto_fit_col(model: &mut EditorModel, col: u32) {
    let (max_row, _) = model.used_bounds_for_autofit();
    let mut width = 40.0f32;
    for r in 0..=max_row.min(500) {
        let text = model.display_text(model.sheet(), r, col);
        if text.is_empty() {
            continue;
        }
        let approx = text
            .chars()
            .map(|ch| if ch.is_ascii() { 7.0 } else { 13.0 })
            .sum::<f32>()
            + 16.0;
        width = width.max(approx);
    }
    model.set_col_width(col, width.min(500.0), true);
}

#[allow(clippy::too_many_arguments)]
fn draw_quadrant(
    painter: &Painter,
    rows: &[RowRect],
    cols: &[ColRect],
    model: &EditorModel,
    theme: &GridTheme,
    layout: &Layout,
    editing_cell: Option<Pos>,
    text_cache: &mut HashMap<(u32, u32), CachedText>,
    revision: u64,
) {
    let sheet = model.sheet();
    let styles = &model.workbook.styles;

    for row in rows {
        for col in cols {
            let cell = sheet.get(row.r, col.c);
            let merge = sheet.get_merge_at(row.r, col.c);
            if let Some(merge) = merge
                && (merge.r1 != row.r || merge.c1 != col.c)
            {
                continue;
            }
            let rect = merge.and_then(|m| layout.merge_rect(m)).unwrap_or_else(|| {
                Rect::from_min_size(Pos2::new(col.x, row.y), Vec2::new(col.w, row.h))
            });
            if let Some(cell) = cell {
                let style = styles.get(cell.s);
                if let Some(bg) = style.bg.as_deref().and_then(parse_hex_color) {
                    painter.rect_filled(rect, CornerRadius::ZERO, bg);
                }
            }

            let right = if let Some(merge) = merge {
                col.c == merge.c2
            } else {
                true
            };
            let bottom = if let Some(merge) = merge {
                row.r == merge.r2
            } else {
                true
            };
            let stroke = Stroke::new(1.0, theme.grid_line);
            if right {
                painter.line_segment([rect.right_top(), rect.right_bottom()], stroke);
            }
            if bottom {
                painter.line_segment([rect.left_bottom(), rect.right_bottom()], stroke);
            }

            if let Some(cell) = cell {
                let skip = editing_cell == Some(Pos::new(row.r, col.c));
                if !skip {
                    draw_cell_text(
                        painter, model, theme, sheet, row.r, col.c, rect, cell, layout, text_cache,
                        revision,
                    );
                }
                let style = styles.get(cell.s);
                if let Some(borders) = &style.borders {
                    draw_borders(painter, rect, borders, theme);
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_cell_text(
    painter: &Painter,
    model: &EditorModel,
    theme: &GridTheme,
    sheet: &crate::core::sheet::Sheet,
    r: u32,
    c: u32,
    rect: Rect,
    cell: &crate::core::types::Cell,
    layout: &Layout,
    text_cache: &mut HashMap<(u32, u32), CachedText>,
    revision: u64,
) {
    // 拖动 / 滚动时文档版本不变，直接复用上一帧格式化好的文本，
    // 省掉每帧的数值格式化与公式取值。
    let key = (r, c);
    let cached = text_cache
        .get(&key)
        .filter(|entry| entry.rev == revision)
        .map(|entry| (entry.text.clone(), entry.is_number));
    let (mut text, is_number) = match cached {
        Some(pair) => pair,
        None => {
            let text = model.display_text(sheet, r, c);
            let is_number = matches!(
                model.computed_value(sheet, r, c, Some(cell)),
                Some(CellValue::Number(_))
            );
            text_cache.insert(
                key,
                CachedText {
                    rev: revision,
                    text: text.clone(),
                    is_number,
                },
            );
            (text, is_number)
        }
    };
    if text.is_empty() {
        return;
    }
    let style = model.workbook.styles.get(cell.s);
    let align = style
        .h_align
        .unwrap_or_else(|| default_h_align(Some(cell), is_number));
    let font = grid_font(style, layout.zoom);
    let color = if text.starts_with('#') {
        theme.danger
    } else {
        style
            .color
            .as_deref()
            .and_then(parse_hex_color)
            .unwrap_or(theme.text)
    };
    let pad = 7.0 * layout.zoom;
    let available = (rect.width() - pad * 2.0).max(1.0);
    let wrap = style.wrap();
    let italics = style.italic();

    if !wrap {
        let measured = painter.layout_no_wrap(text.clone(), font.clone(), color);
        if measured.size().x > available {
            if is_number {
                text = "###".to_owned();
            } else {
                // 文本溢出到相邻空单元格。
                let mut clip = rect;
                if matches!(align, HAlign::Left | HAlign::Center) {
                    let mut cc = c + 1;
                    while cc < MAX_COLS {
                        if sheet.get(r, cc).is_some() || sheet.get_merge_at(r, cc).is_some() {
                            break;
                        }
                        let Some((x, w)) = layout.col_pos(cc) else {
                            break;
                        };
                        clip.max.x = x + w;
                        cc += 1;
                    }
                }
                if matches!(align, HAlign::Right | HAlign::Center) {
                    let mut cc = c;
                    while cc > 0 {
                        cc -= 1;
                        if sheet.get(r, cc).is_some() || sheet.get_merge_at(r, cc).is_some() {
                            break;
                        }
                        let Some((x, _)) = layout.col_pos(cc) else {
                            break;
                        };
                        clip.min.x = x;
                    }
                }
                let p = painter.with_clip_rect(clip);
                let (anchor, x) = match align {
                    HAlign::Left => (Align2::LEFT_CENTER, rect.left() + pad),
                    HAlign::Center => (Align2::CENTER_CENTER, rect.center().x),
                    HAlign::Right => (Align2::RIGHT_CENTER, rect.right() - pad),
                };
                let y = match style.v_align.unwrap_or(VAlign::Middle) {
                    VAlign::Top => rect.top() + 3.0,
                    VAlign::Middle => rect.center().y,
                    VAlign::Bottom => rect.bottom() - 3.0,
                };
                let anchor = match style.v_align.unwrap_or(VAlign::Middle) {
                    VAlign::Top => match align {
                        HAlign::Left => Align2::LEFT_TOP,
                        HAlign::Center => Align2::CENTER_TOP,
                        HAlign::Right => Align2::RIGHT_TOP,
                    },
                    VAlign::Middle => anchor,
                    VAlign::Bottom => match align {
                        HAlign::Left => Align2::LEFT_BOTTOM,
                        HAlign::Center => Align2::CENTER_BOTTOM,
                        HAlign::Right => Align2::RIGHT_BOTTOM,
                    },
                };
                let galley = cell_galley(&p, &text, &font, color, italics, f32::INFINITY);
                let text_rect = anchor.anchor_size(Pos2::new(x, y), galley.size());
                p.galley(text_rect.min, galley, color);
                draw_decorations(&p, text_rect, style.underline(), style.strike(), color);
                return;
            }
        }
    }

    let text_rect = if wrap {
        let galley = cell_galley(painter, &text, &font, color, italics, available);
        let x = match align {
            HAlign::Left => rect.left() + pad,
            HAlign::Center => rect.center().x - galley.size().x / 2.0,
            HAlign::Right => rect.right() - pad - galley.size().x,
        };
        let y = match style.v_align.unwrap_or(VAlign::Middle) {
            VAlign::Top => rect.top() + 3.0,
            VAlign::Middle => rect.center().y - galley.size().y / 2.0,
            VAlign::Bottom => rect.bottom() - 3.0 - galley.size().y,
        };
        let size = galley.size();
        let p = painter.with_clip_rect(rect);
        p.galley(Pos2::new(x, y), galley, color);
        Rect::from_min_size(Pos2::new(x, y), size)
    } else {
        let (anchor, x) = match align {
            HAlign::Left => (Align2::LEFT_CENTER, rect.left() + pad),
            HAlign::Center => (Align2::CENTER_CENTER, rect.center().x),
            HAlign::Right => (Align2::RIGHT_CENTER, rect.right() - pad),
        };
        let y = match style.v_align.unwrap_or(VAlign::Middle) {
            VAlign::Top => rect.top() + 3.0,
            VAlign::Middle => rect.center().y,
            VAlign::Bottom => rect.bottom() - 3.0,
        };
        let anchor = match style.v_align.unwrap_or(VAlign::Middle) {
            VAlign::Top => match align {
                HAlign::Left => Align2::LEFT_TOP,
                HAlign::Center => Align2::CENTER_TOP,
                HAlign::Right => Align2::RIGHT_TOP,
            },
            VAlign::Middle => anchor,
            VAlign::Bottom => match align {
                HAlign::Left => Align2::LEFT_BOTTOM,
                HAlign::Center => Align2::CENTER_BOTTOM,
                HAlign::Right => Align2::RIGHT_BOTTOM,
            },
        };
        let p = painter.with_clip_rect(rect);
        let galley = cell_galley(&p, &text, &font, color, italics, f32::INFINITY);
        let text_rect = anchor.anchor_size(Pos2::new(x, y), galley.size());
        p.galley(text_rect.min, galley, color);
        text_rect
    };
    draw_decorations(
        &painter.with_clip_rect(rect),
        text_rect,
        style.underline(),
        style.strike(),
        color,
    );
}

fn draw_decorations(
    painter: &Painter,
    text_rect: Rect,
    underline: bool,
    strike: bool,
    color: Color32,
) {
    if underline {
        painter.line_segment(
            [
                Pos2::new(text_rect.left(), text_rect.bottom() - 1.0),
                Pos2::new(text_rect.right(), text_rect.bottom() - 1.0),
            ],
            Stroke::new(1.0, color),
        );
    }
    if strike {
        painter.line_segment(
            [
                Pos2::new(text_rect.left(), text_rect.center().y),
                Pos2::new(text_rect.right(), text_rect.center().y),
            ],
            Stroke::new(1.0, color),
        );
    }
}

pub fn grid_font(style: &crate::core::types::CellStyle, zoom: f32) -> FontId {
    let size = (style.font_size() as f32 * zoom).max(6.0);
    // 斜体交给 epaint 的合成斜体（TextFormat.italics）处理，不再单独选字体族，
    // 否则复用正体数据时完全看不出倾斜效果。
    let family = if style.bold() {
        FontFamily::Name("grid-bold".into())
    } else {
        FontFamily::Name("grid-regular".into())
    };
    FontId::new(size, family)
}

/// 单元格文本排版：支持 epaint 的合成斜体（CJK 也会倾斜），
/// 以及按可用宽度换行。
fn cell_galley(
    painter: &Painter,
    text: &str,
    font: &FontId,
    color: Color32,
    italics: bool,
    wrap_width: f32,
) -> std::sync::Arc<egui::Galley> {
    let mut job = egui::text::LayoutJob::single_section(
        text.to_owned(),
        egui::TextFormat {
            font_id: font.clone(),
            color,
            italics,
            ..Default::default()
        },
    );
    job.wrap.max_width = wrap_width;
    painter.layout_job(job)
}

fn draw_borders(
    painter: &Painter,
    rect: Rect,
    borders: &crate::core::types::Borders,
    theme: &GridTheme,
) {
    let draw = |side: Option<&crate::core::types::BorderSide>, a: Pos2, b: Pos2| {
        let Some(side) = side else {
            return;
        };
        if side.style == BorderStyle::None {
            return;
        }
        let width = match side.style {
            BorderStyle::Thick => 3.0,
            BorderStyle::Medium => 2.0,
            _ => 1.0,
        };
        let color = parse_hex_color(&side.color).unwrap_or(theme.border);
        painter.line_segment([a, b], Stroke::new(width, color));
    };
    draw(borders.top.as_ref(), rect.left_top(), rect.right_top());
    draw(
        borders.right.as_ref(),
        rect.right_top(),
        rect.right_bottom(),
    );
    draw(
        borders.bottom.as_ref(),
        rect.left_bottom(),
        rect.right_bottom(),
    );
    draw(borders.left.as_ref(), rect.left_top(), rect.left_bottom());
}

// Keep imports used by future milestones (cell_label, Color32).
#[allow(dead_code)]
fn _unused(_: Color32, _: &str) {
    let _ = cell_label(0, 0);
}
