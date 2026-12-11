use std::path::Path;

use base64::Engine;
use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::commands::DbState;

const MAX_BYTES: u64 = 80 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookItem {
    pub id: i64,
    pub title: String,
    pub format: String,
    pub bytes: i64,
    pub anchor: String,
    pub offset: f64,
    pub updated_at: i64,
}

fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn allowed_ext(ext: &str) -> bool {
    matches!(
        ext,
        "epub" | "pdf" | "txt" | "text" | "md" | "markdown" | "fb2" | "docx" | "mobi" | "azw" | "azw3" | "html" | "htm"
    )
}

fn with_db<T>(state: &State<'_, DbState>, body: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
    let conn = state.0.lock().map_err(err)?;
    body(&conn)
}

fn row_of(row: &rusqlite::Row<'_>) -> rusqlite::Result<BookItem> {
    Ok(BookItem {
        id: row.get(0)?,
        title: row.get(1)?,
        format: row.get(2)?,
        bytes: row.get(3)?,
        anchor: row.get(4)?,
        offset: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

#[tauri::command]
pub fn list_books(state: State<'_, DbState>) -> Result<Vec<BookItem>, String> {
    with_db(&state, |conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id, title, format, bytes, anchor, offset, updated_at FROM books ORDER BY updated_at DESC",
            )
            .map_err(err)?;
        let rows = stmt.query_map([], row_of).map_err(err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(err)
    })
}

#[tauri::command]
pub fn import_book(state: State<'_, DbState>, path: String) -> Result<BookItem, String> {
    let source = Path::new(&path);
    let ext = source
        .extension()
        .and_then(|item| item.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !allowed_ext(&ext) {
        return Err("不支持这个格式。可以用 epub、pdf、txt、markdown、fb2、docx、mobi、azw、azw3、html".into());
    }
    let meta = std::fs::metadata(source).map_err(|_| "读不到这个文件".to_string())?;
    if meta.len() > MAX_BYTES {
        return Err("文件超过 80MB，先拆小一点再导入".into());
    }
    let payload = std::fs::read(source).map_err(err)?;
    let title = source
        .file_stem()
        .and_then(|item| item.to_str())
        .unwrap_or("未命名")
        .trim()
        .to_string();
    let now = chrono_now();
    let id = with_db(&state, |conn| {
        conn.execute(
            "INSERT INTO books (title, format, stored_name, bytes, anchor, offset, created_at, updated_at) VALUES (?1, ?2, '', ?3, '', 0, ?4, ?4)",
            params![title, ext, payload.len() as i64, now],
        )
        .map_err(err)?;
        Ok(conn.last_insert_rowid())
    })?;
    let stored = format!("{id}.{ext}");
    let dir = crate::paths::data_root().join("books");
    std::fs::create_dir_all(&dir).map_err(err)?;
    if let Err(error) = std::fs::write(dir.join(&stored), &payload) {
        let _ = with_db(&state, |conn| {
            conn.execute("DELETE FROM books WHERE id = ?1", params![id]).map_err(err)?;
            Ok(())
        });
        return Err(error.to_string());
    }
    with_db(&state, |conn| {
        conn.execute(
            "UPDATE books SET stored_name = ?1 WHERE id = ?2",
            params![stored, id],
        )
        .map_err(err)?;
        Ok(())
    })?;
    Ok(BookItem {
        id,
        title,
        format: ext,
        bytes: payload.len() as i64,
        anchor: String::new(),
        offset: 0.0,
        updated_at: now,
    })
}

#[tauri::command]
pub fn rename_book(state: State<'_, DbState>, id: i64, title: String) -> Result<(), String> {
    let next = title.trim();
    if next.is_empty() {
        return Err("书名不能是空的".into());
    }
    with_db(&state, |conn| {
        conn.execute(
            "UPDATE books SET title = ?1, updated_at = ?2 WHERE id = ?3",
            params![next, chrono_now(), id],
        )
        .map_err(err)?;
        Ok(())
    })
}

#[tauri::command]
pub fn delete_book(state: State<'_, DbState>, id: i64) -> Result<(), String> {
    let stored: String = with_db(&state, |conn| {
        conn.query_row(
            "SELECT stored_name FROM books WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .map_err(|_| "这本书已经不在了".to_string())
    })?;
    with_db(&state, |conn| {
        conn.execute("DELETE FROM books WHERE id = ?1", params![id]).map_err(err)?;
        Ok(())
    })?;
    if !stored.is_empty() && !stored.contains(['/', '\\']) {
        let _ = std::fs::remove_file(crate::paths::data_root().join("books").join(stored));
    }
    let _ = std::fs::remove_file(cover_path(id));
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverPayload {
    pub mime: String,
    pub data: String,
}

#[tauri::command]
pub fn book_cover(state: State<'_, DbState>, id: i64) -> Result<CoverPayload, String> {
    ensure_book(&state, id)?;
    let path = cover_path(id);
    if !path.exists() {
        return Ok(CoverPayload {
            mime: String::new(),
            data: String::new(),
        });
    }
    let bytes = std::fs::read(&path).map_err(err)?;
    Ok(CoverPayload {
        mime: sniff_image(&bytes).to_string(),
        data: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

#[tauri::command]
pub fn save_book_cover(state: State<'_, DbState>, id: i64, mime: String, data: String) -> Result<(), String> {
    ensure_book(&state, id)?;
    if !mime.starts_with("image/") {
        return Err("封面必须是图片".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.trim())
        .map_err(|_| "封面数据坏了".to_string())?;
    if bytes.len() > 2_000_000 {
        return Err("封面太大".into());
    }
    let dir = crate::paths::data_root().join("books");
    std::fs::create_dir_all(&dir).map_err(err)?;
    std::fs::write(cover_path(id), bytes).map_err(err)
}

fn ensure_book(state: &State<'_, DbState>, id: i64) -> Result<(), String> {
    with_db(state, |conn| {
        conn.query_row("SELECT id FROM books WHERE id = ?1", params![id], |_| Ok(()))
            .map_err(|_| "这本书已经不在了".to_string())
    })
}

fn cover_path(id: i64) -> std::path::PathBuf {
    crate::paths::data_root().join("books").join(format!("{id}.cover"))
}

fn sniff_image(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.len() > 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        "image/webp"
    } else {
        "image/jpeg"
    }
}

#[tauri::command]
pub fn book_file(state: State<'_, DbState>, id: i64) -> Result<String, String> {
    let stored: String = with_db(&state, |conn| {
        conn.query_row(
            "SELECT stored_name FROM books WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .map_err(|_| "这本书已经不在了".to_string())
    })?;
    if stored.is_empty() || stored.contains(['/', '\\']) {
        return Err("书的文件记录坏了".into());
    }
    let bytes = std::fs::read(crate::paths::data_root().join("books").join(stored)).map_err(err)?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[tauri::command]
pub fn save_book_place(state: State<'_, DbState>, id: i64, anchor: String, offset: f64) -> Result<(), String> {
    with_db(&state, |conn| {
        conn.execute(
            "UPDATE books SET anchor = ?1, offset = ?2, updated_at = ?3 WHERE id = ?4",
            params![anchor, offset, chrono_now(), id],
        )
        .map_err(err)?;
        Ok(())
    })
}

fn chrono_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|item| item.as_millis() as i64)
        .unwrap_or(0)
}
