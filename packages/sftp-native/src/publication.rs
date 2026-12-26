use crate::{
    Ack, Error, NativeReceipt, Result,
    read_pipelined::{CHUNK_SIZE, PIPELINE_DEPTH, ack, read_file, regular},
    request::Request,
    session::Session,
};
use russh_sftp::{
    client::error::Error as SftpError,
    protocol::{FileAttributes, OpenFlags, StatusCode},
};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    os::unix::fs::MetadataExt,
};
use tokio::task::JoinSet;

pub(crate) async fn parents(
    session: &Session,
    request: &Request,
    owner: &mut dyn NativeReceipt,
    create: bool,
) -> Result<()> {
    owner.admit()?;
    session.root(request).await?;
    let mut path = request.root.trim_end_matches('/').to_string();
    let parts: Vec<_> = request.final_path.split('/').collect();
    for part in &parts[..parts.len() - 1] {
        owner.admit()?;
        path.push('/');
        path.push_str(part);
        match session.sftp.lstat(&path).await {
            Ok(value) if value.attrs.permissions.map(|mode| mode & 0o170000) == Some(0o40000) => {}
            Err(SftpError::Status(status))
                if create && status.status_code == StatusCode::NoSuchFile =>
            {
                owner.admit()?;
                let mut attrs = FileAttributes::empty();
                attrs.permissions = Some(0o40700);
                ack(session
                    .sftp
                    .mkdir(&path, attrs)
                    .await
                    .map_err(|_| Error::Transport)?)?;
            }
            _ => return Err(Error::Root),
        }
        let actual = session
            .sftp
            .realpath(&path)
            .await
            .map_err(|_| Error::Root)?;
        if actual.files.len() != 1 || actual.files[0].filename != path {
            return Err(Error::Root);
        }
    }
    Ok(())
}

pub async fn download(
    session: &Session,
    request: &Request,
    owner: &mut dyn NativeReceipt,
    output: &mut File,
) -> Result<()> {
    let info = output.metadata().map_err(|_| Error::Local)?;
    if !info.is_file()
        || info.len() != 0
        || info.nlink() != 1
        || info.mode() & 0o077 != 0
        || info.mode() & 0o200 == 0
    {
        return Err(Error::Local);
    }
    output.seek(SeekFrom::Start(0)).map_err(|_| Error::Local)?;
    read_file(session, request, owner, Some(output)).await?;
    output.sync_all().map_err(|_| Error::Local)?;
    Ok(())
}

pub async fn publish(
    session: &Session,
    request: &Request,
    owner: &mut dyn NativeReceipt,
    snapshot: &mut File,
) -> Result<()> {
    let size = request.validate()?;
    let meta = snapshot.metadata().map_err(|_| Error::Local)?;
    if !meta.is_file() || meta.len() != size {
        return Err(Error::Source);
    }
    snapshot
        .seek(SeekFrom::Start(0))
        .map_err(|_| Error::Local)?;
    owner.admit()?;
    parents(session, request, owner, true).await?;
    owner.admit()?;
    let stage = request.path(&request.stage());
    let final_path = request.path(&request.final_path);
    let mut attrs = FileAttributes::empty();
    attrs.permissions = Some(0o100600);
    let handle = session
        .sftp
        .open(
            &stage,
            OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
            attrs,
        )
        .await
        .map_err(|_| Error::Transport)?
        .handle;
    owner.record(Ack::Created)?;
    regular(
        &session
            .sftp
            .fstat(&handle)
            .await
            .map_err(|_| Error::Transport)?
            .attrs,
        0,
    )?;
    let canonical = session
        .sftp
        .realpath(&stage)
        .await
        .map_err(|_| Error::Root)?;
    if canonical.files.len() != 1 || canonical.files[0].filename != stage {
        return Err(Error::Root);
    }
    let mut offset = 0u64;
    let mut completed = 0usize;
    let mut hash = Sha256::new();
    let mut buffer = vec![0u8; CHUNK_SIZE];
    let mut in_flight: JoinSet<Result<()>> = JoinSet::new();
    while offset < size {
        if in_flight.len() >= PIPELINE_DEPTH {
            in_flight
                .join_next()
                .await
                .ok_or(Error::Transport)?
                .map_err(|_| Error::Transport)??;
            completed += 1;
            if completed.is_multiple_of(PIPELINE_DEPTH) {
                owner.admit()?;
            }
        }
        let count = (size - offset).min(CHUNK_SIZE as u64) as usize;
        snapshot
            .read_exact(&mut buffer[..count])
            .map_err(|_| Error::Source)?;
        hash.update(&buffer[..count]);
        let chunk = buffer[..count].to_vec();
        let pos = offset;
        let sftp = session.sftp.clone();
        let h = handle.clone();
        in_flight.spawn(async move {
            ack(sftp
                .write(h, pos, chunk)
                .await
                .map_err(|_| Error::Transport)?)
        });
        offset += count as u64;
    }
    while let Some(res) = in_flight.join_next().await {
        res.map_err(|_| Error::Transport)??;
    }
    if snapshot.read(&mut buffer[..1]).map_err(|_| Error::Source)? != 0
        || <[u8; 32]>::from(hash.finalize()) != request.sha256
    {
        return Err(Error::Source);
    }
    owner.admit()?;
    ack(session
        .sftp
        .fsync(&handle)
        .await
        .map_err(|_| Error::Transport)?)?;
    owner.record(Ack::DataFlushed(size))?;
    ack(session
        .sftp
        .close(handle)
        .await
        .map_err(|_| Error::Transport)?)?;
    owner.record(Ack::Closed)?;
    owner.admit()?;
    parents(session, request, owner, false).await?;
    owner.admit()?;
    // SFTPv3 RENAME refuses an existing destination; never use the overwrite-capable POSIX extension.
    ack(session
        .sftp
        .rename(&stage, &final_path)
        .await
        .map_err(|_| Error::Transport)?)?;
    owner.record(Ack::Renamed)?;
    // Verify through a fresh remote handle without materializing the whole file in memory.
    read_file(session, request, owner, None).await?;
    owner.record(Ack::BytesVerified)?;
    Ok(())
}
