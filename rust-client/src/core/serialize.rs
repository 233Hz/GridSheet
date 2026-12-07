//! 与 Web 版结构一致的本地存档序列化（gzip JSON）。

use std::io::{Read, Write};

use flate2::Compression;
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use serde::{Deserialize, Serialize};

use crate::core::types::{Cell, CellStyle, CellValue, Range, SheetLink, key_col, key_row};
use crate::core::workbook::Workbook;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerializedSheet {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub freeze_rows: u32,
    pub freeze_cols: u32,
    pub cells: Vec<(u32, u32, Option<CellValue>, Option<String>, Option<u32>)>,
    pub merges: Vec<(u32, u32, u32, u32)>,
    pub col_widths: Vec<(u32, f32)>,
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
    pub version: u32,
    pub saved_at: u64,
    pub active_sheet_index: usize,
    pub styles: Vec<CellStyle>,
    pub sheets: Vec<SerializedSheet>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub links: Option<Vec<SerializedLink>>,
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
