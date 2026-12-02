use super::*;
use crate::status::BackupScopeStatus;
use crate::store_rows::{RecordRole, RecordState};

impl Actor {
    pub(super) fn approve_backup(
        &mut self,
        record: &str,
        folder: &str,
        revision: Option<&str>,
    ) -> Result<()> {
        let sid = self.backup_reference(record)?;
        let revision = revision
            .map(super::actions::candidate)
            .transpose()?
            .map(i64::try_from)
            .transpose()
            .map_err(|_| PairingError::CandidateStale)?;
        let foreground = self.foreground.clone();
        let epoch = self.action_epoch;
        self.installation
            .store
            .approve_backup_guarded(&sid, folder, revision, || foreground.authorize(epoch))?;
        self.close_file_sid(&sid)?;
        self.receiver_errors.retain(|(peer, _), _| peer != &sid);
        self.error = None;
        self.refresh_remote_targets();
        Ok(())
    }

    pub(super) fn revoke_backup(&mut self, record: &str) -> Result<()> {
        let sid = self.backup_reference(record)?;
        let foreground = self.foreground.clone();
        let epoch = self.action_epoch;
        self.installation
            .store
            .revoke_backup_guarded(&sid, || foreground.authorize(epoch))?;
        self.close_file_sid(&sid)?;
        self.receiver_errors.retain(|(peer, _), _| peer != &sid);
        self.error = None;
        self.refresh_remote_targets();
        Ok(())
    }

    pub(super) fn remove_device(&mut self, reference: &str) -> Result<()> {
        if self.context.role != OwnerRole::Pc {
            return Err(PairingError::NativeUnsupported);
        }
        let sid = super::actions::reference(reference)?;
        let foreground = self.foreground.clone();
        let epoch = self.action_epoch;
        let revoked = self
            .installation
            .store
            .remove_device_guarded(&sid, || foreground.authorize(epoch))?;
        self.close_file_sid(&sid)?;
        self.peers.retain(|peer| peer.io.sid != Some(sid));
        if self.pc.as_ref().is_some_and(|pc| pc.sid() == &sid) {
            self.pc = None;
        }
        if self
            .retained
            .as_ref()
            .is_some_and(|record| record.sid == sid)
        {
            self.retained = Some(revoked);
        }
        self.receiver_errors.retain(|(peer, _), _| peer != &sid);
        self.error = None;
        self.refresh_remote_targets();
        Ok(())
    }

    fn backup_reference(&self, record: &str) -> Result<[u8; 16]> {
        if self.context.role != OwnerRole::Pc {
            return Err(PairingError::NativeUnsupported);
        }
        let sid = super::actions::reference(record)?;
        if !self.installation.store.record(&sid)?.is_some_and(|record| {
            record.role == RecordRole::Pc && record.state == RecordState::Complete
        }) {
            return Err(PairingError::CandidateStale);
        }
        Ok(sid)
    }

    pub(super) fn backup_status(&self, record: &Record) -> BackupScopeStatus {
        crate::paired_devices::backup_status(&self.installation.store, record, self.fatal)
    }

    pub(super) fn start_remote_pc(&mut self) {
        if let Ok(remote) = crate::remote_pc::RemotePc::start(
            self.installation.identity.spki().clone(),
            self.installation.identity.signing_key(),
            self.installation.certified_key.clone(),
        ) {
            self.remote_pc = Some(remote);
            self.refresh_remote_targets();
        }
    }

    pub(super) fn remote_pc_active(&self) -> bool {
        self.remote_pc.as_ref().is_some_and(|r| r.is_enabled())
    }

    pub(super) fn accept_remote_peers(&mut self) {
        while let Some(io) = self.remote_pc.as_mut().and_then(|r| r.try_accept()) {
            if self.file_transport.live_count() + self.peers.len() >= MAX_PEERS {
                break;
            }
            if let Err(error) = self.file_transport.accept(io) {
                self.observe(error);
            }
        }
    }

    pub(super) fn refresh_remote_targets(&mut self) {
        if self.remote_pc.is_none() {
            return;
        }
        let local_fp = self.installation.identity.spki().fingerprint();
        let mut targets = Vec::new();
        if let Ok(mut stmt) = self
            .installation
            .store
            .conn
            .prepare("SELECT sid FROM records WHERE role=1 AND state=2")
        {
            if let Ok(mut rows) = stmt.query([]) {
                while let Ok(Some(row)) = rows.next() {
                    let Ok(sid) = crate::store_rows::blob::<16>(row, 0) else {
                        continue;
                    };
                    let Ok(Some(record)) = self.installation.store.record(&sid) else {
                        continue;
                    };
                    if let Some(peer) = record.peer.clone() {
                        if self.backup_status(&record).state == "approved" {
                            targets.push(crate::remote_pc::make_target(
                                record.sid, &local_fp, peer,
                            ));
                        }
                    }
                }
            }
        }
        if let Some(remote) = &mut self.remote_pc {
            remote.update_targets(targets);
        }
    }
}
