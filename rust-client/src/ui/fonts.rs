//! 系统字体发现与 egui 字体族注册。

use std::sync::Arc;

use egui::FontFamily;
use egui::epaint::text::{FontData, FontDefinitions};

#[derive(Clone)]
struct Face {
    bytes: Vec<u8>,
    index: u32,
}

pub fn install_fonts(ctx: &egui::Context) {
    let mut db = fontdb::Database::new();
    db.load_system_fonts();

    let regular = load_face(
        &db,
        &[
            "Microsoft YaHei",
            "Microsoft YaHei UI",
            "PingFang SC",
            "Noto Sans CJK SC",
            "Noto Sans SC",
            "Source Han Sans SC",
            "SimHei",
        ],
        fontdb::Weight::NORMAL,
        fontdb::Style::Normal,
    )
    .or_else(|| load_generic(&db));
    let bold = load_face(
        &db,
        &[
            "Microsoft YaHei",
            "Microsoft YaHei UI",
            "PingFang SC",
            "Noto Sans CJK SC",
            "Noto Sans SC",
            "Source Han Sans SC",
            "SimHei",
        ],
        fontdb::Weight::BOLD,
        fontdb::Style::Normal,
    )
    .or_else(|| regular.clone());
    // 中文字体单份 15 MB 上下，四份一起常驻会明显抬高内存占用（实测整应用 400 MB+）。
    // 斜体/粗斜体在下面直接复用正体与粗体的字形数据。

    let mut fonts = FontDefinitions::default();
    egui_phosphor::add_to_fonts(&mut fonts, egui_phosphor::Variant::Regular);
    if let Some(face) = regular {
        insert_face(&mut fonts, "grid-regular", face);
    }
    if let Some(face) = bold {
        insert_face(&mut fonts, "grid-bold", face);
    }

    let proportional = fonts
        .families
        .get(&FontFamily::Proportional)
        .cloned()
        .unwrap_or_default();
    let monospace = fonts
        .families
        .get(&FontFamily::Monospace)
        .cloned()
        .unwrap_or_default();

    // 斜体族复用正体/粗体数据，避免同一份 CJK 字体在内存里存四遍。
    for (family_name, data_name) in [
        ("grid-regular", "grid-regular"),
        ("grid-bold", "grid-bold"),
        ("grid-italic", "grid-regular"),
        ("grid-bold-italic", "grid-bold"),
    ] {
        if !fonts.font_data.contains_key(data_name) {
            continue;
        }
        let mut list = vec![data_name.to_owned()];
        list.extend(proportional.iter().cloned());
        fonts
            .families
            .insert(FontFamily::Name(family_name.into()), list);
    }

    // 让普通 UI 文本也具备中文回退。
    if fonts.font_data.contains_key("grid-regular") {
        fonts
            .families
            .entry(FontFamily::Proportional)
            .or_default()
            .push("grid-regular".to_owned());
        fonts
            .families
            .entry(FontFamily::Monospace)
            .or_default()
            .push("grid-regular".to_owned());
    }
    let _ = monospace;

    ctx.set_fonts(fonts);
}

fn insert_face(fonts: &mut FontDefinitions, name: &str, face: Face) {
    let mut data = FontData::from_owned(face.bytes);
    data.index = face.index;
    fonts.font_data.insert(name.to_owned(), Arc::new(data));
}

fn load_face(
    db: &fontdb::Database,
    families: &[&str],
    weight: fontdb::Weight,
    style: fontdb::Style,
) -> Option<Face> {
    let query_families: Vec<fontdb::Family<'_>> = families
        .iter()
        .map(|name| fontdb::Family::Name(name))
        .collect();
    let query = fontdb::Query {
        families: &query_families,
        weight,
        style,
        stretch: fontdb::Stretch::Normal,
    };
    let id = db.query(&query)?;
    db.with_face_data(id, |data, index| Face {
        bytes: data.to_vec(),
        index,
    })
}

fn load_generic(db: &fontdb::Database) -> Option<Face> {
    let query = fontdb::Query {
        families: &[fontdb::Family::SansSerif],
        ..Default::default()
    };
    let id = db.query(&query)?;
    db.with_face_data(id, |data, index| Face {
        bytes: data.to_vec(),
        index,
    })
}
