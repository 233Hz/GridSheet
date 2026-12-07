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

#[derive(Clone, Debug)]
pub enum GridAction {
    None,
    StartEdit(Pos),
    ContextMenu(Pos, Pos2),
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
        start_x: f32,
        initial: f32,
        size: f32,
    },
    RowResize {
        row: u32,
        start_y: f32,
        initial: f32,
        size: f32,
    },
    HScroll,
    VScroll,
}

pub struct GridState {
    pub scroll_x: f32,
    pub scroll_y: f32,
    pub zoom: f32,
    pub hover: Option<Pos>,
    hover_resize: Option<(AxisKind, u32)>,
    resize_preview: Option<(AxisKind, u32, f32, String)>,
    pub fill_preview: Option<Range>,
    pub point_range: Option<Range>,
    pub editing_cell: Option<Pos>,
    pub find_cells: Vec<Pos>,
    pub diff_cells: Vec<Pos>,
    pub alt_down: bool,
    drag: Option<Drag>,
    pub last_layout: Layout,
}

impl Default for GridState {
    fn default() -> Self {
        Self {
            scroll_x: 0.0,
            scroll_y: 0.0,
            zoom: 1.0,
            hover: None,
            hover_resize: None,
            resize_preview: None,
            fill_preview: None,
            point_range: None,
            editing_cell: None,
            find_cells: Vec::new(),
            diff_cells: Vec::new(),
            alt_down: false,
            drag: None,
            last_layout: Layout::default(),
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
    ) -> GridAction {
        let available = ui.available_size();
        let (rect, response) = ui.allocate_exact_size(available, Sense::click_and_drag());
        if !rect.is_positive() {
            return GridAction::None;
        }

        let mut action = GridAction::None;
        self.alt_down = ui.input(|i| i.modifiers.alt);

        if response.hovered() && !editing {
            let (wheel, zoom_delta) = ui.input(|i| (i.smooth_scroll_delta(), i.zoom_delta()));
            if (zoom_delta - 1.0).abs() > 0.001 {
                self.zoom = clamp(self.zoom * zoom_delta, 0.5, 2.0);
            } else if wheel != Vec2::ZERO {
                self.scroll_x += wheel.x;
                self.scroll_y += wheel.y;
            }
        }

        let mut layout = build_layout(rect, model, self.scroll_x, self.scroll_y, self.zoom);
        self.scroll_x = layout.scroll_x;
        self.scroll_y = layout.scroll_y;

        if !editing {
            self.handle_pointer(ui, &response, model, &layout, &mut action);
            layout = build_layout(rect, model, self.scroll_x, self.scroll_y, self.zoom);
            self.scroll_x = layout.scroll_x;
            self.scroll_y = layout.scroll_y;
        }

        self.draw(ui, model, theme, &layout);
        self.last_layout = layout;
        action
    }

    pub fn cell_rect(&self, r: u32, c: u32) -> Option<Rect> {
        self.last_layout.cell_rect(r, c)
    }

    fn handle_pointer(
        &mut self,
        ui: &mut Ui,
        response: &Response,
        model: &mut EditorModel,
        layout: &Layout,
        action: &mut GridAction,
    ) {
        let Some(pointer) = response.interact_pointer_pos() else {
            if response.hovered() {
                self.update_hover(ui, model, layout);
            }
            return;
        };
        let hit = hit_test(layout, pointer);

        if response.drag_started() {
            self.drag = None;
            if hit == GridHit::HScrollbar {
                self.drag = Some(Drag::HScroll);
                self.scroll_from_h(layout, pointer.x);
                return;
            }
            if hit == GridHit::VScrollbar {
                self.drag = Some(Drag::VScroll);
                self.scroll_from_v(layout, pointer.y);
                return;
            }
            if let Some(col) = col_resize_at(layout, pointer) {
                let initial = model.sheet().col_axis.size(col);
                self.drag = Some(Drag::ColResize {
                    col,
                    start_x: pointer.x,
                    initial,
                    size: initial,
                });
                return;
            }
            if let Some(row) = row_resize_at(layout, pointer) {
                let initial = model.sheet().row_axis.size(row);
                self.drag = Some(Drag::RowResize {
                    row,
                    start_y: pointer.y,
                    initial,
                    size: initial,
                });
                return;
            }
            match hit {
                GridHit::Corner => model.select_all(),
                GridHit::ColHeader(c) => {
                    let modifiers = ui.input(|i| i.modifiers);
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
                    let modifiers = ui.input(|i| i.modifiers);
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
                    let modifiers = ui.input(|i| i.modifiers);
                    if modifiers.alt
                        && !model
                            .lookup_links(&model.active_sheet_id, pos.r, pos.c)
                            .is_empty()
                    {
                        // 关联跳转由上层处理；这里先保留选择。
                        model.set_selection(pos.r, pos.c, false, false);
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
            return;
        }

        if response.dragged() {
            match self.drag.clone() {
                Some(Drag::Select) => {
                    if let GridHit::Body(r, c) = hit {
                        model.set_selection(r, c, true, false);
                    }
                }
                Some(Drag::ColSelect { anchor }) => {
                    if let Some(c) = layout.col_at(pointer.x) {
                        model.select_cols(anchor.min(c), anchor.max(c));
                    }
                }
                Some(Drag::RowSelect { anchor }) => {
                    if let Some(r) = layout.row_at(pointer.y) {
                        model.select_rows(anchor.min(r), anchor.max(r));
                    }
                }
                Some(Drag::ColResize {
                    col,
                    start_x,
                    initial,
                    ..
                }) => {
                    let size = clamp(
                        (initial + (pointer.x - start_x) / self.zoom).round(),
                        24.0,
                        2000.0,
                    );
                    self.drag = Some(Drag::ColResize {
                        col,
                        start_x,
                        initial,
                        size,
                    });
                    let x = layout
                        .col_pos(col)
                        .map(|(x, _)| x + size * self.zoom)
                        .unwrap_or(pointer.x);
                    self.resize_preview =
                        Some((AxisKind::Col, col, x, format!("{} px", size as i32)));
                }
                Some(Drag::RowResize {
                    row,
                    start_y,
                    initial,
                    ..
                }) => {
                    let size = clamp(
                        (initial + (pointer.y - start_y) / self.zoom).round(),
                        18.0,
                        1000.0,
                    );
                    self.drag = Some(Drag::RowResize {
                        row,
                        start_y,
                        initial,
                        size,
                    });
                    let y = layout
                        .row_pos(row)
                        .map(|(y, _)| y + size * self.zoom)
                        .unwrap_or(pointer.y);
                    self.resize_preview =
                        Some((AxisKind::Row, row, y, format!("{} px", size as i32)));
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
                    Drag::ColResize { col, size, .. } => {
                        model.set_col_width(col, size, false);
                    }
                    Drag::RowResize { row, size, .. } => {
                        model.set_row_height(row, size, false);
                    }
                    _ => {}
                }
            }
            self.resize_preview = None;
        }

        if response.double_clicked() {
            if let GridHit::Body(r, c) = hit {
                *action = GridAction::StartEdit(Pos::new(r, c));
            } else if let Some(col) = col_resize_at(layout, pointer) {
                auto_fit_col(model, col);
            } else if let Some(row) = row_resize_at(layout, pointer) {
                let _ = row;
            }
        }

        if response.secondary_clicked() {
            if let GridHit::Body(r, c) = hit {
                if !model.is_selected(r, c) {
                    model.set_selection(r, c, false, false);
                }
                *action = GridAction::ContextMenu(Pos::new(r, c), Pos2::new(pointer.x, pointer.y));
            }
        }

        if response.hovered() {
            self.update_hover(ui, model, layout);
        }
    }

    fn update_hover(&mut self, ui: &mut Ui, _model: &EditorModel, layout: &Layout) {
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
        self.hover_resize = None;
        match hit_test(layout, pointer) {
            GridHit::Body(r, c) => {
                self.hover = Some(Pos::new(r, c));
                ui.ctx().set_cursor_icon(egui::CursorIcon::Default);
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
        let ratio = clamp((x - track.left() - thumb.width() / 2.0) / span, 0.0, 1.0);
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
        let ratio = clamp((y - track.top() - thumb.height() / 2.0) / span, 0.0, 1.0);
        self.scroll_y = ratio * layout.max_scroll_y;
    }

    fn draw(&self, ui: &Ui, model: &EditorModel, theme: &GridTheme, layout: &Layout) {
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
            painter.text(
                rect.center(),
                Align2::CENTER_CENTER,
                col_label(col.c),
                font.clone(),
                if active {
                    theme.header_active_text
                } else {
                    theme.header_text
                },
            );
            painter.line_segment(
                [rect.left_top(), rect.left_bottom()],
                Stroke::new(1.0, theme.header_border),
            );
            if model
                .sheet()
                .filter_range
                .is_some_and(|range| range.c1 <= col.c && range.c2 >= col.c)
            {
                painter.text(
                    Pos2::new(rect.right() - 8.0, rect.center().y),
                    Align2::CENTER_CENTER,
                    "▾",
                    FontId::new(9.0, FontFamily::Proportional),
                    theme.header_text,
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
            painter.rect_filled(track, CornerRadius::ZERO, theme.scroll_track);
            painter.rect_filled(thumb, CornerRadius::ZERO, theme.scroll_thumb);
        }
        if let (Some(track), Some(thumb)) = (layout.v_track, layout.v_thumb) {
            painter.rect_filled(track, CornerRadius::ZERO, theme.scroll_track);
            painter.rect_filled(thumb, CornerRadius::ZERO, theme.scroll_thumb);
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
) -> Layout {
    let sheet = model.sheet_mut();
    let freeze_cols = sheet.freeze_cols;
    let freeze_rows = sheet.freeze_rows;
    let left = rect.left() + HEADER_WIDTH;
    let top = rect.top() + HEADER_HEIGHT;
    let body = Rect::from_min_max(Pos2::new(left, top), rect.max);

    let freeze_w = sheet.col_axis.offset(freeze_cols) * zoom;
    let freeze_h = sheet.row_axis.offset(freeze_rows) * zoom;
    let total_w = sheet.col_axis.total() * zoom;
    let total_h = sheet.row_axis.total() * zoom;
    let max_scroll_x = (total_w - body.width()).max(0.0);
    let max_scroll_y = (total_h - body.height()).max(0.0);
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
        let content = (total_w - freeze_w).max(1.0);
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
        let content = (total_h - freeze_h).max(1.0);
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
    if let Some(track) = layout.h_track {
        if track.contains(pos) {
            return GridHit::HScrollbar;
        }
    }
    if let Some(track) = layout.v_track {
        if track.contains(pos) {
            return GridHit::VScrollbar;
        }
    }
    match (layout.row_at(pos.y), layout.col_at(pos.x)) {
        (Some(r), Some(c)) => GridHit::Body(r, c),
        _ => GridHit::Outside,
    }
}

fn col_resize_at(layout: &Layout, pos: Pos2) -> Option<u32> {
    if pos.y > layout.top || pos.x < layout.left {
        return None;
    }
    for col in layout.cols_frozen.iter().chain(layout.cols_scroll.iter()) {
        if (pos.x - (col.x + col.w)).abs() <= 4.0 {
            return Some(col.c);
        }
        if (pos.x - col.x).abs() <= 2.0 && col.c > 0 {
            return Some(col.c - 1);
        }
    }
    None
}

fn row_resize_at(layout: &Layout, pos: Pos2) -> Option<u32> {
    if pos.x > layout.left || pos.y < layout.top {
        return None;
    }
    for row in layout.rows_frozen.iter().chain(layout.rows_scroll.iter()) {
        if (pos.y - (row.y + row.h)).abs() <= 4.0 {
            return Some(row.r);
        }
        if (pos.y - row.y).abs() <= 2.0 && row.r > 0 {
            return Some(row.r - 1);
        }
    }
    None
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

fn draw_quadrant(
    painter: &Painter,
    rows: &[RowRect],
    cols: &[ColRect],
    model: &EditorModel,
    theme: &GridTheme,
    layout: &Layout,
    editing_cell: Option<Pos>,
) {
    let sheet = model.sheet();
    let styles = &model.workbook.styles;

    for row in rows {
        for col in cols {
            let cell = sheet.get(row.r, col.c);
            let merge = sheet.get_merge_at(row.r, col.c);
            if let Some(merge) = merge {
                if merge.r1 != row.r || merge.c1 != col.c {
                    continue;
                }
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
                        painter,
                        model,
                        theme,
                        sheet,
                        row.r,
                        col.c,
                        rect,
                        cell,
                        layout.zoom,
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

fn draw_cell_text(
    painter: &Painter,
    model: &EditorModel,
    theme: &GridTheme,
    sheet: &crate::core::sheet::Sheet,
    r: u32,
    c: u32,
    rect: Rect,
    cell: &crate::core::types::Cell,
    zoom: f32,
) {
    let text = model.display_text(sheet, r, c);
    if text.is_empty() {
        return;
    }
    let style = model.workbook.styles.get(cell.s);
    let computed = model.computed_value(sheet, r, c, Some(cell));
    let is_number = matches!(computed, Some(CellValue::Number(_)));
    let align = style
        .h_align
        .unwrap_or_else(|| default_h_align(Some(cell), is_number));
    let font = grid_font(style, zoom);
    let color = if text.starts_with('#') {
        theme.danger
    } else {
        style
            .color
            .as_deref()
            .and_then(parse_hex_color)
            .unwrap_or(theme.text)
    };
    let pad = 7.0 * zoom;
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
    let text_rect = p.text(Pos2::new(x, y), anchor, &text, font.clone(), color);
    if style.underline() {
        p.line_segment(
            [
                Pos2::new(text_rect.left(), text_rect.bottom() - 1.0),
                Pos2::new(text_rect.right(), text_rect.bottom() - 1.0),
            ],
            Stroke::new(1.0, color),
        );
    }
    if style.strike() {
        p.line_segment(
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
    let family = match (style.bold(), style.italic()) {
        (true, true) => FontFamily::Name("grid-bold-italic".into()),
        (true, false) => FontFamily::Name("grid-bold".into()),
        (false, true) => FontFamily::Name("grid-italic".into()),
        (false, false) => FontFamily::Name("grid-regular".into()),
    };
    FontId::new(size, family)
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
