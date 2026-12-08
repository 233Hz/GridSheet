//! 与 Web 版结构一致的本地存档序列化（gzip JSON）。

use std::io::{Read, Write};

use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use serde::{Deserialize, Serialize};

use crate::core::types::{Cell, CellStyle, CellValue, Range, SheetLink, key_col, key_row};
use crate::core::workbook::Workbook;

/// (行, 列, 字面值, 公式, 样式 id)
pub type SerializedCell = (u32, u32, Option<CellValue>, Option<String>, Option<u32>);

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerializedSheet {
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default)]
    pub freeze_rows: u32,
    #[serde(default)]
    pub freeze_cols: u32,
    #[serde(default)]
    pub cells: Vec<SerializedCell>,
    #[serde(default)]
    pub merges: Vec<(u32, u32, u32, u32)>,
    #[serde(default)]
    pub col_widths: Vec<(u32, f32)>,
    #[serde(default)]
    pub row_heights: Vec<(u32, f32)>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SerializedLinkSide {
    pub sheet: String,
    pub col: u32,
    pub r1: u32,
    pub r2: u32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SerializedLink {
    pub a: SerializedLinkSide,
    pub b: SerializedLinkSide,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerializedDoc {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub saved_at: u64,
    #[serde(default)]
    pub active_sheet_index: usize,
    #[serde(default)]
    pub styles: Vec<CellStyle>,
    #[serde(default)]
    pub sheets: Vec<SerializedSheet>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub links: Option<Vec<SerializedLink>>,
}

fn default_version() -> u32 {
    1
}

pub fn serialize_workbook(workbook: &Workbook, active_sheet_id: &str) -> SerializedDoc {
    let sheets = workbook
        .sheets
        .iter()
        .map(|sheet| {
            let cells = sheet
                .cells
                .iter()
                .map(|(key, cell)| {
                    (
                        key_row(*key),
                        key_col(*key),
                        cell.v.clone(),
                        cell.f.clone(),
                        cell.s,
                    )
                })
                .collect();
            SerializedSheet {
                name: sheet.name.clone(),
                color: sheet.color.clone(),
                freeze_rows: sheet.freeze_rows,
                freeze_cols: sheet.freeze_cols,
                cells,
                merges: sheet
                    .merges
                    .iter()
                    .map(|m| (m.r1, m.c1, m.r2, m.c2))
                    .collect(),
                col_widths: sheet.col_axis.overrides_in(0, u32::MAX),
                row_heights: sheet.row_axis.overrides_in(0, u32::MAX),
            }
        })
        .collect();

    let links = workbook
        .links
        .iter()
        .filter_map(|link| {
            let a = workbook.sheet_by_id(&link.a.sheet_id)?;
            let b = workbook.sheet_by_id(&link.b.sheet_id)?;
            Some(SerializedLink {
                a: SerializedLinkSide {
                    sheet: a.name.clone(),
                    col: link.a.col,
                    r1: link.a.r1,
                    r2: link.a.r2,
                },
                b: SerializedLinkSide {
                    sheet: b.name.clone(),
                    col: link.b.col,
                    r1: link.b.r1,
                    r2: link.b.r2,
                },
            })
        })
        .collect();

    SerializedDoc {
        version: 1,
        saved_at: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
        active_sheet_index: workbook
            .sheets
            .iter()
            .position(|sheet| sheet.id == active_sheet_id)
            .unwrap_or(0),
        styles: workbook.styles.to_vec(),
        sheets,
        links: Some(links),
    }
}

pub fn workbook_from_doc(doc: &SerializedDoc) -> Workbook {
    let mut workbook = Workbook::new(false);
    workbook.styles.load(doc.styles.clone());
    for (index, data) in doc.sheets.iter().enumerate() {
        let name = if data.name.is_empty() {
            format!("工作表{}", index + 1)
        } else {
            data.name.clone()
        };
        let sheet = workbook.add_sheet(Some(&name), None);
        sheet.color = data.color.clone();
        sheet.freeze_rows = data.freeze_rows;
        sheet.freeze_cols = data.freeze_cols;
        for (r, c, v, f, s) in &data.cells {
            let cell = Cell {
                v: v.clone(),
                f: f.clone(),
                s: *s,
            };
            if !cell.is_empty() {
                sheet.set_raw(*r, *c, Some(cell));
            }
        }
        if !data.merges.is_empty() {
            sheet.set_merges(
                data.merges
                    .iter()
                    .map(|(r1, c1, r2, c2)| Range::new(*r1, *c1, *r2, *c2))
                    .collect(),
            );
        }
        sheet.col_axis.load(data.col_widths.clone());
        sheet.row_axis.load(data.row_heights.clone());
    }
    if workbook.sheets.is_empty() {
        workbook.add_sheet(None, None);
    }

    let mut by_name = std::collections::HashMap::new();
    for sheet in &workbook.sheets {
        by_name.insert(sheet.name.clone(), sheet.id.clone());
    }
    if let Some(links) = &doc.links {
        for link in links {
            let (Some(a), Some(b)) = (by_name.get(&link.a.sheet), by_name.get(&link.b.sheet))
            else {
                continue;
            };
            let id = workbook.next_link_id();
            workbook.links.push(SheetLink {
                id,
                a: crate::core::types::LinkSide {
                    sheet_id: a.clone(),
                    col: link.a.col,
                    r1: link.a.r1.min(link.a.r2),
                    r2: link.a.r1.max(link.a.r2),
                },
                b: crate::core::types::LinkSide {
                    sheet_id: b.clone(),
                    col: link.b.col,
                    r1: link.b.r1.min(link.b.r2),
                    r2: link.b.r1.max(link.b.r2),
                },
            });
        }
    }
    workbook
}

pub fn encode_doc(doc: &SerializedDoc) -> anyhow::Result<Vec<u8>> {
    let json = serde_json::to_vec(doc)?;
    let mut encoder = GzEncoder::new(Vec::new(), Compression::new(3));
    encoder.write_all(&json)?;
    Ok(encoder.finish()?)
}

pub fn decode_doc(bytes: &[u8]) -> anyhow::Result<SerializedDoc> {
    let mut decoder = GzDecoder::new(bytes);
    let mut json = Vec::new();
    decoder.read_to_end(&mut json)?;
    Ok(serde_json::from_slice(&json)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::sample::create_sample_workbook;

    #[test]
    fn legacy_document_with_missing_fields_is_accepted() {
        let json = r#"{
            "version": 1,
            "savedAt": 0,
            "activeSheetIndex": 0,
            "styles": [],
            "sheets": [{"name": "旧表"}]
        }"#;
        let doc: SerializedDoc = serde_json::from_slice(json.as_bytes()).unwrap();
        let workbook = workbook_from_doc(&doc);
        assert_eq!(workbook.sheets.len(), 1);
        assert_eq!(workbook.sheets[0].name, "旧表");
        assert!(workbook.sheets[0].cells.is_empty());
    }

    #[test]
    fn links_round_trip_by_sheet_name() {
        let mut workbook = create_sample_workbook();
        let ids: Vec<String> = workbook
            .sheets
            .iter()
            .map(|sheet| sheet.id.clone())
            .collect();
        if ids.len() < 2 {
            workbook.add_sheet(Some("第二表"), None);
        }
        let a = workbook.sheets[0].id.clone();
        let b = workbook.sheets[1].id.clone();
        workbook.links.push(SheetLink {
            id: "k1".to_owned(),
            a: crate::core::types::LinkSide {
                sheet_id: a,
                col: 0,
                r1: 2,
                r2: 9,
            },
            b: crate::core::types::LinkSide {
                sheet_id: b,
                col: 1,
                r1: 0,
                r2: 4,
            },
        });
        let doc = serialize_workbook(&workbook, &workbook.sheets[0].id);
        let bytes = encode_doc(&doc).unwrap();
        let restored = workbook_from_doc(&decode_doc(&bytes).unwrap());
        assert_eq!(restored.links.len(), 1);
        assert_eq!(restored.links[0].a.col, 0);
        assert_eq!(restored.links[0].b.r2, 4);
        assert_eq!(
            restored
                .sheet_by_id(&restored.links[0].a.sheet_id)
                .unwrap()
                .name,
            restored.sheets[0].name
        );
    }

    #[test]
    fn empty_document_round_trips() {
        let workbook = Workbook::default();
        let doc = serialize_workbook(&workbook, &workbook.sheets[0].id);
        let restored = workbook_from_doc(&decode_doc(&encode_doc(&doc).unwrap()).unwrap());
        assert_eq!(restored.sheets.len(), 1);
    }
}
