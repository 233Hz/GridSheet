//! 网格与界面的单色主题令牌。

use egui::Color32;

#[derive(Clone, Copy, Debug)]
pub struct GridTheme {
    pub dark: bool,
    pub background: Color32,
    pub text: Color32,
    pub grid_line: Color32,
    pub header_bg: Color32,
    pub header_text: Color32,
    pub header_active_bg: Color32,
    pub header_active_text: Color32,
    pub header_border: Color32,
    pub border: Color32,
    pub selection_fill: Color32,
    pub selection_border: Color32,
    pub active_border: Color32,
    pub handle: Color32,
    pub handle_border: Color32,
    pub scroll_track: Color32,
    pub scroll_thumb: Color32,
    pub scroll_thumb_hover: Color32,
    pub freeze_line: Color32,
    pub danger: Color32,
}

impl GridTheme {
    pub fn light() -> Self {
        Self {
            dark: false,
            background: Color32::from_rgb(0xff, 0xff, 0xff),
            text: Color32::from_rgb(0x11, 0x11, 0x11),
            grid_line: Color32::from_rgb(0xec, 0xec, 0xec),
            header_bg: Color32::from_rgb(0xf5, 0xf5, 0xf5),
            header_text: Color32::from_rgb(0x66, 0x66, 0x66),
            header_active_bg: Color32::from_rgb(0xeb, 0xeb, 0xeb),
            header_active_text: Color32::from_rgb(0x11, 0x11, 0x11),
            header_border: Color32::from_rgb(0xe5, 0xe5, 0xe5),
            border: Color32::from_rgb(0xe5, 0xe5, 0xe5),
            selection_fill: Color32::from_rgba_unmultiplied(17, 17, 17, 15),
            selection_border: Color32::from_rgb(0x11, 0x11, 0x11),
            active_border: Color32::from_rgb(0x11, 0x11, 0x11),
            handle: Color32::from_rgb(0x11, 0x11, 0x11),
            handle_border: Color32::from_rgb(0xff, 0xff, 0xff),
            scroll_track: Color32::from_rgba_unmultiplied(17, 17, 17, 13),
            scroll_thumb: Color32::from_rgba_unmultiplied(17, 17, 17, 71),
            scroll_thumb_hover: Color32::from_rgba_unmultiplied(17, 17, 17, 115),
            freeze_line: Color32::from_rgb(0x99, 0x99, 0x99),
            danger: Color32::from_rgb(0x11, 0x11, 0x11),
        }
    }

    pub fn dark() -> Self {
        Self {
            dark: true,
            background: Color32::from_rgb(0x1a, 0x1a, 0x1a),
            text: Color32::from_rgb(0xf5, 0xf5, 0xf5),
            grid_line: Color32::from_rgb(0x2a, 0x2a, 0x2a),
            header_bg: Color32::from_rgb(0x22, 0x22, 0x22),
            header_text: Color32::from_rgb(0xb3, 0xb3, 0xb3),
            header_active_bg: Color32::from_rgb(0x2e, 0x2e, 0x2e),
            header_active_text: Color32::from_rgb(0xfa, 0xfa, 0xfa),
            header_border: Color32::from_rgb(0x33, 0x33, 0x33),
            border: Color32::from_rgb(0x33, 0x33, 0x33),
            selection_fill: Color32::from_rgba_unmultiplied(250, 250, 250, 26),
            selection_border: Color32::from_rgb(0xfa, 0xfa, 0xfa),
            active_border: Color32::from_rgb(0xff, 0xff, 0xff),
            handle: Color32::from_rgb(0xfa, 0xfa, 0xfa),
            handle_border: Color32::from_rgb(0x11, 0x11, 0x11),
            scroll_track: Color32::from_rgba_unmultiplied(250, 250, 250, 15),
            scroll_thumb: Color32::from_rgba_unmultiplied(250, 250, 250, 77),
            scroll_thumb_hover: Color32::from_rgba_unmultiplied(250, 250, 250, 128),
            freeze_line: Color32::from_rgb(0x80, 0x80, 0x80),
            danger: Color32::from_rgb(0xfa, 0xfa, 0xfa),
        }
    }

    pub fn from_dark(dark: bool) -> Self {
        if dark { Self::dark() } else { Self::light() }
    }
}

pub fn parse_hex_color(text: &str) -> Option<Color32> {
    let hex = text.trim().trim_start_matches('#');
    let hex = if hex.len() == 3 {
        hex.chars().flat_map(|ch| [ch, ch]).collect::<String>()
    } else {
        hex.to_owned()
    };
    if hex.len() != 6 {
        return None;
    }
    let value = u32::from_str_radix(&hex, 16).ok()?;
    Some(Color32::from_rgb(
        ((value >> 16) & 0xff) as u8,
        ((value >> 8) & 0xff) as u8,
        (value & 0xff) as u8,
    ))
}
