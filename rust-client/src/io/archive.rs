//! `.gridsheet.gz` 存档导入导出，与 Web 版存档结构一致。

use std::fs;
use std::io::Write;
use std::path::Path;

use crate::core::model::EditorModel;
use crate::core::serialize::{decode_doc, encode_doc, serialize_workbook, workbook_from_doc};
use crate::core::workbook::Workbook;

pub fn save_archive(model: &EditorModel, path: &Path) -> anyhow::Result<()> {
    let doc = serialize_workbook(&model.workbook, &model.active_sheet_id);
    let bytes = encode_doc(&doc)?;
    let tmp = path.with_extension("tmp");
    {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

pub fn load_archive(path: &Path) -> anyhow::Result<(Workbook, usize)> {
    let bytes = fs::read(path)?;
    let doc = decode_doc(&bytes)?;
    Ok((workbook_from_doc(&doc), doc.active_sheet_index))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::sample::create_sample_workbook;

    #[test]
    fn archive_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("doc.gridsheet.gz");
        let model = EditorModel::new(Some(create_sample_workbook()));
        save_archive(&model, &path).unwrap();
        let (workbook, active) = load_archive(&path).unwrap();
        assert_eq!(workbook.sheets.len(), model.workbook.sheets.len());
        assert!(active < workbook.sheets.len());
        assert_eq!(workbook.sheets[0].name, "销售报表");
    }
}
