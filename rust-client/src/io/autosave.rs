//! 原生自动保存：用户数据目录下的 gzip JSON，原子写入。

use std::fs;
use std::path::PathBuf;

use directories::ProjectDirs;
use flate2::Compression;
use flate2::write::GzEncoder;

use crate::core::model::EditorModel;
use crate::core::serialize::{decode_doc, serialize_workbook, workbook_from_doc};
use crate::core::workbook::Workbook;

pub fn autosave_path() -> Option<PathBuf> {
    let dirs = ProjectDirs::from("com", "233Hz", "GridSheet")?;
    Some(dirs.data_dir().join("autosave.v1.json.gz"))
}

pub fn save(model: &EditorModel) -> anyhow::Result<()> {
    let path = autosave_path().ok_or_else(|| anyhow::anyhow!("无法定位用户数据目录"))?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let doc = serialize_workbook(&model.workbook, &model.active_sheet_id);
    let tmp = path.with_extension("tmp");
    {
        let file = fs::File::create(&tmp)?;
        let mut encoder = GzEncoder::new(file, Compression::new(3));
        serde_json::to_writer(&mut encoder, &doc)?;
        let file = encoder.finish()?;
        file.sync_all()?;
    }
    fs::rename(&tmp, &path)?;
    Ok(())
}

pub fn load() -> Option<(Workbook, usize)> {
    let path = autosave_path()?;
    let bytes = fs::read(path).ok()?;
    let doc = decode_doc(&bytes).ok()?;
    Some((workbook_from_doc(&doc), doc.active_sheet_index))
}

/// 删除本地自动存档（"清空本地存档"入口）。
pub fn clear() -> anyhow::Result<()> {
    let Some(path) = autosave_path() else {
        return Err(anyhow::anyhow!("无法定位用户数据目录"));
    };
    if path.exists() {
        fs::remove_file(&path)?;
    }
    let tmp = path.with_extension("tmp");
    if tmp.exists() {
        fs::remove_file(tmp)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::sample::create_sample_workbook;
    use crate::core::serialize::encode_doc;

    #[test]
    fn round_trips_document_bytes() {
        let workbook = create_sample_workbook();
        let doc = serialize_workbook(&workbook, &workbook.sheets[0].id);
        let bytes = encode_doc(&doc).unwrap();
        let decoded = decode_doc(&bytes).unwrap();
        assert_eq!(decoded.sheets.len(), workbook.sheets.len());
        assert_eq!(decoded.sheets[0].name, "销售报表");
        let restored = workbook_from_doc(&decoded);
        assert_eq!(restored.sheets[0].name, "销售报表");
        assert_eq!(restored.sheets[0].freeze_rows, 2);
    }
}
