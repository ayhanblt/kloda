use super::super::{Actor, Listener};
use crate::{
    error::{PairingError, Result},
    state::Phase,
};

impl Actor {
    pub(crate) fn ensure_listener(&mut self) -> Result<()> {
        if let Some(listener) = &self.listener {
            return listener.route.check_local();
        }
        let port = self.installation.listener_port()?;
        #[cfg(target_os = "android")]
        let (route, socket, hint) = crate::route::listener(port, &self.context.platform)?;
        #[cfg(not(target_os = "android"))]
        let (route, socket, hint) = crate::route::listener(port)?;
        socket
            .set_nonblocking(true)
            .map_err(|_| PairingError::LanUnavailable)?;
        // Persist the actual stable bound port before any secret or QR can be generated.
        self.installation.save_listener_port(hint.port)?;
        route.check_local()?;
        self.listener = Some(Listener {
            route,
            socket,
            hint,
        });
        Ok(())
    }

    pub(crate) fn refresh_listener_for_invitation(&mut self) -> Result<()> {
        #[cfg(not(target_os = "android"))]
        let idle_transfers = self.file_transport.live_count() == 0;
        #[cfg(target_os = "android")]
        let idle_transfers = true;
        if self.peers.is_empty()
            && idle_transfers
            && self.pc.as_ref().is_none_or(|pc| {
                matches!(pc.phase(), Phase::Open | Phase::Invalid | Phase::Revoked)
            })
        {
            self.listener = None;
        }
        self.ensure_listener()
    }
}
