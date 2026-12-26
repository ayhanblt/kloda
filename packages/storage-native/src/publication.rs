//! Wire evidence only: native owners persist ACKs and atomically decide Completed.
use crate::paths::{relative_path, source_uuid};
use sha2::{Digest, Sha256};
use smb2::client::{Connection, Tree, stream::FileReader};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    sync::Arc,
};
use tokio::task::JoinSet;

const SMB_CHUNK_BYTES: usize = 512 * 1024;
const SMB_READ_PIPELINE: usize = 8;

pub(crate) async fn read_pipelined(
    reader: FileReader,
    size: u64,
    expected_sha256: [u8; 32],
    mut output: Option<&mut File>,
    receipt: &mut impl NativeReceipt,
) -> Result<(), PublishError> {
    if reader.size() != size || reader.info().is_directory {
        return Err(PublishError::VerificationFailed);
    }
    let shared = Arc::new(reader);
    let mut hash = Sha256::new();
    let mut next_issue = 0u64;
    let mut next_commit = 0u64;
    let mut reorder: BTreeMap<u64, Vec<u8>> = BTreeMap::new();
    let mut in_flight: JoinSet<(u64, u64, smb2::Result<Vec<u8>>)> = JoinSet::new();
    while next_commit < size {
        while in_flight.len() < SMB_READ_PIPELINE && next_issue < size {
            let length = (size - next_issue).min(SMB_CHUNK_BYTES as u64);
            let pos = next_issue;
            next_issue += length;
            let r = shared.clone();
            in_flight.spawn(async move { (pos, length, r.read_at(pos, length).await) });
        }
        let (pos, length, res) = in_flight
            .join_next()
            .await
            .ok_or(PublishError::VerificationFailed)?
            .map_err(|_| PublishError::VerificationFailed)?;
        let bytes = res?;
        if bytes.len() as u64 != length {
            return Err(PublishError::VerificationFailed);
        }
        reorder.insert(pos, bytes);
        receipt.admit()?;
        while let Some(chunk) = reorder.remove(&next_commit) {
            if let Some(file) = output.as_deref_mut() {
                file.write_all(&chunk)?;
            }
            hash.update(&chunk);
            next_commit += chunk.len() as u64;
        }
    }
    drop(in_flight);
    if let Ok(reader) = Arc::try_unwrap(shared) {
        reader.close().await?;
    }
    if hash.finalize().as_slice() != expected_sha256 {
        return Err(PublishError::VerificationFailed);
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ack {
    Created,
    DataFlushed(u64),
    Closed,
    Renamed,
    BytesVerified,
}

#[derive(Debug)]
pub enum PublishError {
    InvalidInput,
    SnapshotChanged,
    VerificationFailed,
    Admission,
    Journal,
    Local(std::io::Error),
    Wire(smb2::Error),
}
impl From<std::io::Error> for PublishError {
    fn from(error: std::io::Error) -> Self {
        Self::Local(error)
    }
}
impl From<smb2::Error> for PublishError {
    fn from(error: smb2::Error) -> Self {
        Self::Wire(error)
    }
}
impl std::fmt::Display for PublishError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::InvalidInput => "invalid_publication",
            Self::SnapshotChanged => "snapshot_changed",
            Self::VerificationFailed => "verification_failed",
            Self::Admission => "admission_changed",
            Self::Journal => "receipt_write_failed",
            Self::Local(_) => "snapshot_io_failed",
            Self::Wire(_) => "smb_io_failed",
        })
    }
}
impl std::error::Error for PublishError {}

pub trait NativeReceipt {
    /// Recheck cancellation, route, source and immutable target/credential generations.
    fn admit(&mut self) -> Result<(), PublishError>;
    /// Must durably record this received ACK before returning; do not fence it away.
    fn record(&mut self, ack: Ack) -> Result<(), PublishError>;
}

pub struct Publication<'a> {
    pub operation_id: &'a str,
    pub final_path: &'a str,
    pub size: u64,
    pub sha256: [u8; 32],
}
impl Publication<'_> {
    pub(crate) fn staged_path(&self) -> Result<String, PublishError> {
        let name = self.final_path.rsplit('/').next().unwrap_or_default();
        if !source_uuid(self.operation_id)
            || self.operation_id != self.operation_id.to_ascii_lowercase()
            || !relative_path(self.final_path)
            || name.to_lowercase().starts_with(".kloda-")
            || self.size > i64::MAX as u64
        {
            return Err(PublishError::InvalidInput);
        }
        let parent = self.final_path.rsplit_once('/').map(|(p, _)| p);
        let stage = format!(".kloda-smb-{}.part", self.operation_id);
        let path = parent.map_or(stage.clone(), |p| format!("{p}/{stage}"));
        if !relative_path(&path) {
            return Err(PublishError::InvalidInput);
        }
        Ok(path)
    }
}

/// Takes a native-owned, private, immutable snapshot FD. Never reopens a source path.
/// No retry/adoption or remote cleanup: any uncertain response leaves review to its owner.
pub async fn publish(
    conn: &mut Connection,
    tree: Arc<Tree>,
    snapshot: &mut File,
    job: &Publication<'_>,
    receipt: &mut impl NativeReceipt,
) -> Result<(), PublishError> {
    let staged = job.staged_path()?;
    if !conn.should_encrypt() {
        return Err(PublishError::InvalidInput);
    }
    let info = snapshot.metadata()?;
    if !info.is_file() || info.len() != job.size {
        return Err(PublishError::SnapshotChanged);
    }
    snapshot.seek(SeekFrom::Start(0))?;
    receipt.admit()?;
    if let Some((parent, _)) = job.final_path.rsplit_once('/') {
        let mut prefix = String::new();
        for component in parent.split('/') {
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(component);
            receipt.admit()?;
            match tree.create_directory(conn, &prefix).await {
                Ok(()) => {}
                Err(error) if error.kind() == smb2::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
            receipt.admit()?;
            let info = tree.stat(conn, &prefix).await?;
            if !info.is_directory || info.attributes.0 & smb2::FileAttributes::REPARSE_POINT != 0 {
                return Err(PublishError::InvalidInput);
            }
        }
    }
    let mut writer = tree
        .create_file_writer_exclusive(conn.clone(), &staged)
        .await?;
    receipt.record(Ack::Created)?;
    let mut buffer = vec![0u8; SMB_CHUNK_BYTES];
    let mut hash = Sha256::new();
    let mut total = 0u64;
    loop {
        receipt.admit()?;
        let count = snapshot.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        total = total
            .checked_add(count as u64)
            .ok_or(PublishError::SnapshotChanged)?;
        if total > job.size {
            return Err(PublishError::SnapshotChanged);
        }
        hash.update(&buffer[..count]);
        writer.write_chunk(&buffer[..count]).await?;
    }
    if total != job.size || hash.finalize().as_slice() != job.sha256 {
        return Err(PublishError::SnapshotChanged);
    }
    receipt.admit()?;
    writer.flush_checkpoint().await?;
    // flush_checkpoint confirms every full WRITE and FLUSH, not merely queued data.
    receipt.record(Ack::DataFlushed(writer.bytes_written()))?;
    if writer.bytes_written() != job.size {
        return Err(PublishError::VerificationFailed);
    }
    receipt.admit()?;
    let confirmed = writer.finish().await?;
    receipt.record(Ack::Closed)?;
    if confirmed != job.size {
        return Err(PublishError::VerificationFailed);
    }
    receipt.admit()?;
    tree.rename(conn, &staged, job.final_path).await?;
    receipt.record(Ack::Renamed)?;
    receipt.admit()?;
    let reader = tree.open_file_reader(conn.clone(), job.final_path).await?;
    read_pipelined(reader, job.size, job.sha256, None, receipt).await?;
    receipt.admit()?;
    receipt.record(Ack::BytesVerified)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_aliases_and_separates_staging_from_final() {
        let mut job = Publication {
            operation_id: "01234567-89ab-cdef-0123-456789abcdef",
            final_path: "photos/source.png",
            size: 0,
            sha256: [0; 32],
        };
        assert_eq!(
            job.staged_path().unwrap(),
            "photos/.kloda-smb-01234567-89ab-cdef-0123-456789abcdef.part"
        );
        for path in [
            "../source",
            "x?y",
            ".KLODA-SMB-owned.part",
            ".Kloda-smb-owned.part",
            "CON.txt",
        ] {
            job.final_path = path;
            assert!(job.staged_path().is_err());
        }
        job.final_path = "safe";
        job.operation_id = "01234567-89AB-cdef-0123-456789abcdef";
        assert!(job.staged_path().is_err());
    }
}
