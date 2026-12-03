import { backupDestinations } from '../api/backup-destinations';
import { cloudDestinations } from '../api/cloud-destinations';
import { ftps } from '../api/ftps';
import { pairing } from '../api/pairing';
import { sftp } from '../api/sftp';
import { smb } from '../api/smb';
import { loadIntroSeen } from './intro-storage';

export type StartupRoute = 'intro' | 'welcome' | 'home';

export async function hasConfiguredMobileTarget(): Promise<boolean> {
  const [pairingRes, pcRes, webdavRes, cloudRes, smbRes, sftpRes, ftpsRes] = await Promise.allSettled([
    pairing.status(),
    backupDestinations.pcSelected(),
    backupDestinations.status(),
    cloudDestinations.list(),
    smb.status(),
    sftp.status(),
    ftps.status(),
  ]);
  if (pairingRes.status === 'fulfilled') {
    const { phase, peerFingerprint } = pairingRes.value;
    if (phase === 'complete' || phase === 'consumed_pending_ack' || Boolean(peerFingerprint)) return true;
  }
  if (pcRes.status === 'fulfilled' && pcRes.value) return true;
  if (webdavRes.status === 'fulfilled' && webdavRes.value.configured) return true;
  if (cloudRes.status === 'fulfilled' && cloudRes.value.length > 0) return true;
  if (smbRes.status === 'fulfilled' && smbRes.value.configured) return true;
  if (sftpRes.status === 'fulfilled' && sftpRes.value.configured) return true;
  if (ftpsRes.status === 'fulfilled' && ftpsRes.value.configured) return true;
  return false;
}

export async function resolveMobileStartupRoute(): Promise<StartupRoute> {
  const [seenRes, hasTargetRes] = await Promise.allSettled([loadIntroSeen(), hasConfiguredMobileTarget()]);
  if (hasTargetRes.status === 'fulfilled' && hasTargetRes.value) return 'home';
  const seen = seenRes.status === 'fulfilled' ? seenRes.value : true;
  return seen ? 'welcome' : 'intro';
}
