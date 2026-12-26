use crate::{
    Error, NativeReceipt, Result, publication::parents, request::Request, session::Session,
};
use russh_sftp::{
    client::{RawSftpSession, error::Error as SftpError},
    protocol::{FileAttributes, OpenFlags, StatusCode},
};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs::File, io::Write, sync::Arc};
use tokio::task::JoinSet;

pub(crate) const PIPELINE_DEPTH: usize = 16;
pub(crate) const CHUNK_SIZE: usize = 32768;

pub(crate) fn ack(value: russh_sftp::protocol::Status) -> Result<()> {
    if value.status_code == StatusCode::Ok {
        Ok(())
    } else {
        Err(Error::Transport)
    }
}

pub(crate) fn regular(attrs: &FileAttributes, size: u64) -> Result<()> {
    if attrs.permissions.map(|mode| mode & 0o170000) != Some(0o100000) || attrs.size != Some(size) {
        return Err(Error::Verification);
    }
    Ok(())
}

async fn read_chunk_exact(
    sftp: Arc<RawSftpSession>,
    handle: String,
    offset: u64,
    wanted: u32,
) -> Result<Vec<u8>> {
    let mut buf = Vec::with_capacity(wanted as usize);
    let mut pos = offset;
    let mut rem = wanted;
    while rem > 0 {
        let data = sftp
            .read(handle.clone(), pos, rem)
            .await
            .map_err(|_| Error::Transport)?
            .data;
        if data.is_empty() || data.len() > rem as usize {
            return Err(Error::Verification);
        }
        let len = data.len();
        buf.extend_from_slice(&data);
        pos += len as u64;
        rem -= len as u32;
    }
    Ok(buf)
}

pub(crate) async fn read_file(
    session: &Session,
    request: &Request,
    owner: &mut dyn NativeReceipt,
    mut output: Option<&mut File>,
) -> Result<()> {
    let size = request.validate()?;
    owner.admit()?;
    parents(session, request, owner, false).await?;
    let path = request.path(&request.final_path);
    regular(
        &session
            .sftp
            .lstat(&path)
            .await
            .map_err(|_| Error::Transport)?
            .attrs,
        size,
    )?;
    owner.admit()?;
    let handle = session
        .sftp
        .open(&path, OpenFlags::READ, FileAttributes::empty())
        .await
        .map_err(|_| Error::Transport)?
        .handle;
    regular(
        &session
            .sftp
            .fstat(&handle)
            .await
            .map_err(|_| Error::Transport)?
            .attrs,
        size,
    )?;
    let mut hash = Sha256::new();
    let mut next_issue = 0u64;
    let mut next_commit = 0u64;
    let mut completed = 0usize;
    let mut reorder: BTreeMap<u64, Vec<u8>> = BTreeMap::new();
    let mut in_flight: JoinSet<(u64, Result<Vec<u8>>)> = JoinSet::new();
    while next_commit < size {
        while in_flight.len() < PIPELINE_DEPTH && next_issue < size {
            let wanted = (size - next_issue).min(CHUNK_SIZE as u64) as u32;
            let pos = next_issue;
            next_issue += u64::from(wanted);
            let sftp = session.sftp.clone();
            let h = handle.clone();
            in_flight.spawn(async move { (pos, read_chunk_exact(sftp, h, pos, wanted).await) });
        }
        let (pos, res) = in_flight
            .join_next()
            .await
            .ok_or(Error::Transport)?
            .map_err(|_| Error::Transport)?;
        reorder.insert(pos, res?);
        completed += 1;
        if completed.is_multiple_of(PIPELINE_DEPTH) {
            owner.admit()?;
        }
        while let Some(data) = reorder.remove(&next_commit) {
            if let Some(file) = output.as_deref_mut() {
                file.write_all(&data).map_err(|_| Error::Local)?;
            }
            hash.update(&data);
            next_commit += data.len() as u64;
        }
    }
    match session.sftp.read(&handle, size, 1).await {
        Err(SftpError::Status(status)) if status.status_code == StatusCode::Eof => {}
        _ => return Err(Error::Verification),
    }
    regular(
        &session
            .sftp
            .fstat(&handle)
            .await
            .map_err(|_| Error::Transport)?
            .attrs,
        size,
    )?;
    ack(session
        .sftp
        .close(handle)
        .await
        .map_err(|_| Error::Transport)?)?;
    if <[u8; 32]>::from(hash.finalize()) != request.sha256 {
        return Err(Error::Verification);
    }
    parents(session, request, owner, false).await?;
    owner.admit()?;
    Ok(())
}
