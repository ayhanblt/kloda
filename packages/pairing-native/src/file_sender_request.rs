use crate::error::{PairingError, Result};
use crate::file_sender_command::{Command, Task};
use crate::store_rows::Record;
use axum::body::Body;
use axum::http::Request;

pub(super) fn build(record: &Record, task: &Task) -> Result<(Request<Body>, usize)> {
    use crate::file_protocol::{CHUNK_LIMIT, METADATA_LIMIT};
    let (method, path, bytes, offset) = match &task.command {
        Command::Create { upload } => (
            "POST",
            "/v1/operations".to_owned(),
            serde_json::to_vec(upload).map_err(|_| PairingError::InvalidRequest)?,
            None,
        ),
        Command::Status { id } => ("GET", format!("/v1/operations/{id}"), Vec::new(), None),
        Command::Chunk {
            id, offset, length, ..
        } => (
            "PUT",
            format!("/v1/operations/{id}/bytes"),
            read(task, *offset, *length)?,
            Some(*offset),
        ),
        Command::Finalize { id } => (
            "POST",
            format!("/v1/operations/{id}/finalize"),
            Vec::new(),
            None,
        ),
        Command::List { after } => (
            "GET",
            after
                .as_ref()
                .map(|id| format!("/v1/photos?after={id}"))
                .unwrap_or_else(|| "/v1/photos".to_owned()),
            Vec::new(),
            None,
        ),
        Command::Restore { id, offset } => (
            "GET",
            format!("/v1/photos/{id}/bytes"),
            Vec::new(),
            Some(*offset),
        ),
        Command::Scope => ("GET", "/v1/scope".to_owned(), Vec::new(), None),
    };
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header(
            "host",
            record
                .hint
                .as_ref()
                .map(|h| h.ip.to_string())
                .unwrap_or_else(|| "kloda.remote".to_owned()),
        )
        .header("x-kloda-pair", crate::qr_base64::encode(&record.sid))
        .header("content-length", bytes.len().to_string());
    if let Some(offset) = offset {
        request = request.header("x-kloda-offset", offset.to_string());
    }
    if matches!(&task.command, Command::Create { .. }) {
        request = request.header("content-type", "application/json");
    }
    let limit = match task.command {
        Command::List { .. } => METADATA_LIMIT * 32,
        Command::Restore { .. } => CHUNK_LIMIT,
        _ => METADATA_LIMIT,
    };
    Ok((
        request
            .body(Body::from(bytes))
            .map_err(|_| PairingError::InvalidRequest)?,
        limit,
    ))
}

#[cfg(unix)]
fn read(task: &Task, offset: u64, length: usize) -> Result<Vec<u8>> {
    use std::os::unix::fs::FileExt;
    let file = task.file.as_ref().ok_or(PairingError::InvalidRequest)?;
    if offset
        .checked_add(length as u64)
        .ok_or(PairingError::InvalidRequest)?
        > file
            .metadata()
            .map_err(|_| PairingError::BackupUnavailable)?
            .len()
    {
        return Err(PairingError::InvalidRequest);
    }
    let mut bytes = vec![0; length];
    file.read_exact_at(&mut bytes, offset)
        .map_err(|_| PairingError::BackupUnavailable)?;
    Ok(bytes)
}

#[cfg(not(unix))]
fn read(_: &Task, _: u64, _: usize) -> Result<Vec<u8>> {
    Err(PairingError::NativeUnsupported)
}
