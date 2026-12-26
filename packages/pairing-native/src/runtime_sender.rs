use super::*;
use crate::file_protocol::OperationState;
use crate::file_sender_command::{Command, Reply, Task};
use crate::store_rows::{Record, RecordRole, RecordState};
use std::time::Instant;

const LAN_PROBE_TIMEOUT: Duration = Duration::from_millis(2500);
const LAN_RETURN_PROBE: Duration = Duration::from_millis(300);
const LAN_RETURN_INTERVAL: Duration = Duration::from_secs(30);

impl Actor {
    pub(super) fn transfer(
        &mut self,
        text: &str,
        task: Task,
        epoch: Option<u64>,
        background_active: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
    ) -> Result<Reply> {
        let result = self.transfer_checked(text, task, epoch, background_active);
        if result.is_err() {
            self.file_sender = None;
        }
        result
    }
    fn try_connect_lan(
        &self,
        record: &Record,
        hint: &crate::qr::LanHint,
        check_foreground: &impl Fn() -> Result<()>,
        timeout: Duration,
    ) -> Result<(Option<crate::route::Route>, crate::file_sender::Channel)> {
        #[cfg(target_os = "android")]
        let route = crate::route::for_peer(hint, &self.context.platform)?;
        #[cfg(not(target_os = "android"))]
        let route = crate::route::for_peer(hint)?;
        route.check(hint.ip)?;
        check_foreground()?;
        let socket = route.connect(hint, timeout)?;
        let channel = self.file_transport.runtime().block_on(async {
            tokio::time::timeout(
                Duration::from_secs(5),
                crate::file_sender::Channel::connect(
                    socket,
                    self.installation.certified_key.clone(),
                    record,
                    || {
                        check_foreground()?;
                        route.check(hint.ip)
                    },
                ),
            )
            .await
            .map_err(|_| PairingError::ConnectionClosed)?
        })?;
        Ok((Some(route), channel))
    }
    fn connect_file_channel(
        &mut self,
        record: &Record,
        hint: &crate::qr::LanHint,
        check_foreground: &impl Fn() -> Result<()>,
    ) -> Result<(Option<crate::route::Route>, crate::file_sender::Channel)> {
        match self.try_connect_lan(record, hint, check_foreground, LAN_PROBE_TIMEOUT) {
            Ok(connected) => return Ok(connected),
            Err(
                error @ (PairingError::Cancelled
                | PairingError::CandidateStale
                | PairingError::TlsRejected),
            ) => return Err(error),
            Err(_) => {}
        }
        check_foreground()?;
        let context = &self.context;
        let net = crate::route::network_class(context);
        crate::remote_phone::check_remote_policy(net)?;
        if self.remote_phone.is_none() {
            self.remote_phone = Some(crate::remote_phone::RemotePhone::new()?);
        }
        let remote = self
            .remote_phone
            .as_ref()
            .ok_or(PairingError::RemoteUnavailable)?;
        let channel = remote.connect(
            record,
            self.installation.identity.spki(),
            &self.installation.identity.signing_key(),
            &self.installation.certified_key,
            || {
                check_foreground()?;
                crate::remote_phone::check_remote_policy(crate::route::network_class(context))
            },
        )?;
        self.last_lan_probe = Some(Instant::now());
        Ok((None, channel))
    }
    fn check_channel_route(
        &self,
        route: Option<&crate::route::Route>,
        hint: &crate::qr::LanHint,
    ) -> Result<()> {
        match route {
            Some(route) => route.check(hint.ip),
            None => {
                crate::remote_phone::check_remote_policy(crate::route::network_class(&self.context))
            }
        }
    }
    fn transfer_once(
        &mut self,
        channel: &mut crate::file_sender::Channel,
        route: Option<&crate::route::Route>,
        hint: &crate::qr::LanHint,
        task: Task,
        check_foreground: &impl Fn() -> Result<()>,
    ) -> Result<Reply> {
        self.check_channel_route(route, hint)?;
        self.guard()?;
        let context = &self.context;
        let check_route = || {
            check_foreground()?;
            match route {
                Some(r) => r.check(hint.ip),
                None => {
                    crate::remote_phone::check_remote_policy(crate::route::network_class(context))
                }
            }
        };
        let timeout = if route.is_some() {
            Duration::from_secs(30)
        } else {
            Duration::from_secs(45)
        };
        self.file_transport.runtime().block_on(async {
            tokio::time::timeout(timeout, channel.transfer(task, check_route))
                .await
                .map_err(|_| PairingError::OutcomeUnknown)?
        })
    }
    fn maybe_return_to_lan(
        &mut self,
        record: &Record,
        hint: &crate::qr::LanHint,
        check_foreground: &impl Fn() -> Result<()>,
    ) {
        let is_remote = self
            .file_sender
            .as_ref()
            .is_some_and(|(_, ch)| ch.is_remote());
        if !is_remote
            || self
                .last_lan_probe
                .is_some_and(|t| t.elapsed() < LAN_RETURN_INTERVAL)
        {
            return;
        }
        self.last_lan_probe = Some(Instant::now());
        if let Ok(lan) = self.try_connect_lan(record, hint, check_foreground, LAN_RETURN_PROBE) {
            self.file_sender = Some(lan);
        }
    }
    fn transfer_checked(
        &mut self,
        text: &str,
        task: Task,
        epoch: Option<u64>,
        background_active: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
    ) -> Result<Reply> {
        let foreground = self.foreground.clone();
        let check_foreground =
            || foreground.check_transfer_cancel(epoch, background_active.as_deref());
        check_foreground()?;
        self.guard()?;
        if !matches!(self.context.role, OwnerRole::Phone) {
            return Err(PairingError::NativeUnsupported);
        }
        let sid = super::actions::reference(text)?;
        let record = self
            .installation
            .store
            .record(&sid)?
            .ok_or(PairingError::CandidateStale)?;
        if record.role != RecordRole::Phone
            || record.state != RecordState::Complete
            || record.peer.is_none()
        {
            return Err(PairingError::CandidateStale);
        }
        let hint = record.hint.as_ref().ok_or(PairingError::ContinuityLost)?;
        if self
            .file_sender
            .as_ref()
            .is_some_and(|(_, channel)| !channel.matches(&record))
        {
            self.file_sender = None;
        }
        self.maybe_return_to_lan(&record, hint, &check_foreground);
        let reused = self.file_sender.is_some();
        let (mut route, mut channel) = match self.file_sender.take() {
            Some(sender) => sender,
            None => self.connect_file_channel(&record, hint, &check_foreground)?,
        };
        let retry_task = if reused {
            Some(Task {
                command: task.command.clone(),
                file: match task.file.as_ref() {
                    Some(file) => Some(
                        file.try_clone()
                            .map_err(|_| PairingError::BackupUnavailable)?,
                    ),
                    None => None,
                },
            })
        } else {
            None
        };
        let reply =
            match self.transfer_once(&mut channel, route.as_ref(), hint, task, &check_foreground) {
                Ok(reply) => reply,
                Err(PairingError::ConnectionClosed | PairingError::OutcomeUnknown)
                    if retry_task.is_some() =>
                {
                    drop(channel);
                    check_foreground()?;
                    self.guard()?;
                    let (fresh_route, fresh_channel) =
                        self.connect_file_channel(&record, hint, &check_foreground)?;
                    route = fresh_route;
                    channel = fresh_channel;
                    let retry_task = retry_task.unwrap();
                    if let Command::Chunk {
                        id, offset, length, ..
                    } = &retry_task.command
                    {
                        let status_reply = self.transfer_once(
                            &mut channel,
                            route.as_ref(),
                            hint,
                            Task {
                                command: Command::Status { id: id.clone() },
                                file: None,
                            },
                            &check_foreground,
                        )?;
                        let already_committed = status_reply.operation.as_ref().is_some_and(|op| {
                            op.state == OperationState::Completed
                                || op.offset >= *offset + *length as u64
                        });
                        if already_committed {
                            status_reply
                        } else {
                            self.transfer_once(
                                &mut channel,
                                route.as_ref(),
                                hint,
                                retry_task,
                                &check_foreground,
                            )?
                        }
                    } else {
                        self.transfer_once(
                            &mut channel,
                            route.as_ref(),
                            hint,
                            retry_task,
                            &check_foreground,
                        )?
                    }
                }
                Err(error) => return Err(error),
            };
        self.guard()?;
        let current = self
            .installation
            .store
            .record(&sid)?
            .ok_or(PairingError::ContinuityLost)?;
        if current.role != RecordRole::Phone
            || current.state != RecordState::Complete
            || !channel.matches(&current)
        {
            return Err(PairingError::ContinuityLost);
        }
        check_foreground()?;
        self.check_channel_route(route.as_ref(), hint)?;
        self.file_sender = Some((route, channel));
        Ok(reply)
    }
}
