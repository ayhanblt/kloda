use super::*;
use crate::status::UnpairResult;
use crate::store_rows::{RecordRole, RecordState};

impl Actor {
    #[cfg(not(target_os = "android"))]
    pub(super) fn file_step(&mut self, now: u64) {
        let lan_ok = self
            .listener
            .as_ref()
            .ok_or(PairingError::LanUnavailable)
            .and_then(|listener| self.file_transport.check_routes(&listener.route));
        if lan_ok.is_err() {
            self.file_transport.close_lan_peers();
            if let Some(pc) = &mut self.pc {
                if matches!(pc.phase(), Phase::Open | Phase::Reserved) {
                    pc.invalidate();
                }
            }
            self.peers.clear();
            self.listener = None;
            if self.file_transport.remote_count() == 0 {
                if let Err(error) = lan_ok {
                    self.observe(error);
                }
                return;
            }
        }
        for _ in 0..8 {
            let progressed = self.file_transport.poll_burst(64, true);
            if progressed {
                self.last_file_activity = now;
            }
            let Some(command) = self.file_transport.next() else {
                break;
            };
            self.last_file_activity = now;
            if command.reply.is_closed() {
                continue;
            }
            let authorized = self.guard().and_then(|_| {
                command.evidence.check_live()?;
                match command.evidence.origin {
                    crate::file_transport_io::PeerOrigin::Lan(ip) => self
                        .listener
                        .as_ref()
                        .ok_or(PairingError::LanUnavailable)?
                        .route
                        .check(ip),
                    crate::file_transport_io::PeerOrigin::Remote { pair_id, .. } => {
                        if command.sid == pair_id {
                            Ok(())
                        } else {
                            Err(PairingError::TlsRejected)
                        }
                    }
                }
            });
            let revoke = matches!(&command.request, crate::file_protocol::Request::RevokePair);
            let request_kind = super::desktop::request_kind(&command.request);
            let result = match authorized {
                Ok(()) => self.file_receiver.execute(
                    &mut self.installation.store,
                    &command.sid,
                    &command.evidence.peer,
                    command.request,
                ),
                Err(error) => Err(crate::file_protocol::Error::from(error)),
            };
            // A caller-supplied SID cannot grow the error ledger without native durable trust.
            let known_peer = self
                .installation
                .store
                .record(&command.sid)
                .is_ok_and(|record| {
                    record.is_some_and(|record| {
                        record.role == RecordRole::Pc
                            && record.peer.as_ref() == Some(&command.evidence.peer)
                    })
                });
            if known_peer {
                super::desktop::observe_file_result(
                    &mut self.receiver_errors,
                    command.sid,
                    request_kind,
                    &result,
                );
            }
            if self.retained.as_ref().is_some_and(|record| {
                record.sid == command.sid && record.peer.as_ref() == Some(&command.evidence.peer)
            }) {
                let target_error = result.as_ref().err().and_then(super::desktop::target_error);
                if let Some(error) = target_error {
                    self.error = Some(error);
                } else if result.is_ok()
                    && matches!(
                        self.error,
                        Some(
                            PairingError::AclBusy
                                | PairingError::AclUnavailable
                                | PairingError::BackupUnavailable
                                | PairingError::BackupFull
                                | PairingError::BackupBusy
                                | PairingError::BackupPermissionDenied
                                | PairingError::BackupPathRejected
                                | PairingError::BackupScopeChanged
                        )
                    )
                {
                    self.error = None;
                }
            }
            if revoke && result.is_ok() {
                self.receiver_errors
                    .retain(|(sid, _), _| sid != &command.sid);
                self.file_transport
                    .close_peer(&command.evidence.peer, Some(&command.evidence));
                self.drop_sid(&command.sid);
                if self.focuses(&command.sid) {
                    if let Err(error) = self.refresh(&command.sid) {
                        self.observe(error);
                    }
                }
            }
            let _ = command.reply.send(result);
            self.file_transport.flush_replies();
            if revoke {
                break;
            }
        }
        // Replies are flushed above on the same tick; the next tick pumps any remaining work.
    }

    pub(super) fn close_file_sid(&mut self, sid: &[u8; 16]) -> Result<()> {
        if let Some(peer) = self
            .installation
            .store
            .record(sid)?
            .and_then(|record| record.peer)
        {
            self.file_transport.close_peer(&peer, None);
        }
        Ok(())
    }

    pub(super) fn remove_pairing(&mut self, text: &str, online: bool) -> Result<()> {
        if !matches!(self.context.role, OwnerRole::Phone) {
            return Err(PairingError::NativeUnsupported);
        }
        let sid = super::actions::reference(text)?;
        if !self
            .retained
            .as_ref()
            .is_some_and(|record| record.sid == sid && record.role == RecordRole::Phone)
        {
            return Err(PairingError::CandidateStale);
        }
        let record = self
            .installation
            .store
            .record(&sid)?
            .ok_or(PairingError::CandidateStale)?;
        if record.role != RecordRole::Phone {
            return Err(PairingError::CandidateStale);
        }
        if self.phone.as_ref().is_some_and(|work| work.sid != sid)
            || (online && record.state != RecordState::Complete)
        {
            return Err(PairingError::CandidateStale);
        }
        self.drop_sid(&sid);
        self.unpair_result = None;
        if online {
            self.phone = None;
            self.terminal = None;
            self.retained = Some(record.clone());
            let confirmed = self.confirm_pc_revoke(&record);
            if let Err(error) = confirmed {
                self.unpair_result = Some(UnpairResult {
                    state: "pc_unconfirmed",
                    error_code: Some(error.code()),
                });
                self.error = Some(error);
                return Ok(());
            }
            // An ACK for a stale native binding cannot remove a newer pairing.
            self.guard()?;
            let current = self
                .installation
                .store
                .record(&sid)?
                .ok_or(PairingError::ContinuityLost)?;
            if current.role != RecordRole::Phone
                || current.state != RecordState::Complete
                || current.expected != record.expected
                || current.peer != record.peer
            {
                return Err(PairingError::ContinuityLost);
            }
        }
        let revoked = self.installation.store.phone_revoke(&sid)?;
        self.phone = None;
        self.terminal = None;
        self.retained = Some(revoked);
        self.unpair_result = Some(UnpairResult {
            state: if online { "pc_confirmed" } else { "local_only" },
            error_code: None,
        });
        self.error = None;
        Ok(())
    }

    fn confirm_pc_revoke(&mut self, record: &Record) -> Result<()> {
        if record.state != RecordState::Complete || record.peer.is_none() {
            return Err(PairingError::TlsRejected);
        }
        let hint = record.hint.as_ref().ok_or(PairingError::ContinuityLost)?;
        let lan_result = (|| {
            #[cfg(target_os = "android")]
            let route = crate::route::for_peer(hint, &self.context.platform)?;
            #[cfg(not(target_os = "android"))]
            let route = crate::route::for_peer(hint)?;
            route.check(hint.ip)?;
            let socket = route.connect(hint, Duration::from_millis(250))?;
            let key = self.installation.certified_key.clone();
            self.file_transport.runtime().block_on(async {
                tokio::time::timeout(
                    Duration::from_secs(3),
                    crate::file_transport_client::revoke(socket, key, record, &route),
                )
                .await
                .map_err(|_| PairingError::ConnectionClosed)?
            })
        })();
        if lan_result.is_ok() {
            return Ok(());
        }
        let net = crate::route::network_class(&self.context);
        crate::remote_phone::check_remote_policy(net)?;
        if self.remote_phone.is_none() {
            self.remote_phone = Some(crate::remote_phone::RemotePhone::new()?);
        }
        let context = &self.context;
        let check_policy =
            || crate::remote_phone::check_remote_policy(crate::route::network_class(context));
        let channel = self
            .remote_phone
            .as_ref()
            .ok_or(PairingError::RemoteUnavailable)?
            .connect_bounded(
                record,
                self.installation.identity.spki(),
                &self.installation.identity.signing_key(),
                &self.installation.certified_key,
                Duration::from_secs(6),
                check_policy,
            )?;
        self.file_transport.runtime().block_on(async {
            tokio::time::timeout(
                Duration::from_secs(5),
                crate::file_transport_client::revoke_channel(channel, record, check_policy),
            )
            .await
            .map_err(|_| PairingError::ConnectionClosed)?
        })
    }
}
