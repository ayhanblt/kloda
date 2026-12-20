import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useTranslation } from 'react-i18next';
import { cloudDestinations, providerLabel } from '../../../shared/api/cloud-destinations';
import { smb } from '../../../shared/api/smb';
import { sftp } from '../../../shared/api/sftp';
import { ftps } from '../../../shared/api/ftps';
import { s3, type S3Provider } from '../../../shared/api/s3';
import type { OtherTarget } from './home-status';

// Reads every destination's own status for the home summary; read-only, no sign-in, form or run side effects.
// A module that is missing or fails to answer contributes no destination.
async function read(label: (key: string) => string): Promise<OtherTarget[]> {
  const [cloud, smbStatus, sftpStatus, ftpsStatus, ...s3Status] = await Promise.allSettled([cloudDestinations.list(), smb.status(), sftp.status(),
    ftps.status(), ...(['amazon-s3', 's3-compatible'] as S3Provider[]).map(provider => s3.status(provider))]);
  const targets: OtherTarget[] = [];
  // The original WebDAV profile is listed too; the home status already reads it through KlodaBackup.
  if (cloud.status === 'fulfilled') for (const item of cloud.value.filter(value => value.provider !== 'webdav')) targets.push({ id: item.targetId, label: label(providerLabel(item.provider)), kind: 'cloud', provider: item.provider, driver: 'cloud', enabled: item.enabled, running: item.run?.state === 'running', run: item.run });
  for (const [result, id, driver] of [[smbStatus, 'smb', 'smb'], [sftpStatus, 'sftp', 'sftp'], [ftpsStatus, 'ftp', 'ftps']] as const) {
    if (result.status !== 'fulfilled' || !result.value.configured) continue;
    const value = result.value;
    targets.push({ id: value.targetId ?? id, label: label(`ui.providers.${id}`), kind: 'lan', provider: id, driver, enabled: value.enabled, running: value.running, run: value.run,
      errorCode: value.errorCode, automaticError: value.automaticError });
  }
  for (const result of s3Status) {
    if (result.status !== 'fulfilled' || !result.value.configured) continue;
    const value = result.value;
    targets.push({ id: value.provider, label: label(`ui.providers.${value.provider}`), kind: 'cloud', provider: value.provider, driver: 's3', enabled: value.enabled, running: value.running,
      run: value.run ? { state: value.run.state, errorCode: value.run.errorCode } : undefined });
  }
  return targets;
}

function controlTarget(target: OtherTarget, action: 'run' | 'pause'): Promise<unknown> | undefined {
  switch (target.driver) {
    case 'cloud': return action === 'run' ? cloudDestinations.runNow(target.id) : cloudDestinations.pause(target.id);
    case 'smb': return smb.action(action);
    case 'sftp': return sftp.action(action);
    case 'ftps': return ftps.action(action);
    default: return undefined;
  }
}

export function useOtherTargets() {
  const { t } = useTranslation();
  const [targets, setTargets] = useState<OtherTarget[]>([]);
  const [working, setWorking] = useState(false);
  const mounted = useRef(true);
  const epoch = useRef(0);
  const refresh = async () => {
    const version = ++epoch.current;
    const value = await read((key) => t(key));
    if (mounted.current && version === epoch.current) setTargets(value);
  };
  const running = targets.some(target => target.enabled && (target.running || target.run?.state === 'running'));
  useEffect(() => {
    mounted.current = true;
    void refresh();
    const listener = AppState.addEventListener('change', (state) => { if (state === 'active') void refresh(); });
    const timer = running ? setInterval(() => { void refresh(); }, 2000) : undefined;
    return () => { mounted.current = false; listener.remove(); if (timer) clearInterval(timer); };
  }, [running, t]);
  const drive = async (action: 'run' | 'pause', match: (target: OtherTarget) => boolean) => {
    const selected = targets.filter(target => target.enabled && match(target));
    if (!selected.length) return;
    if (mounted.current) setWorking(true);
    try {
      await Promise.allSettled(selected.map(target => controlTarget(target, action)));
      await refresh();
    } finally {
      if (mounted.current) setWorking(false);
    }
  };
  const pauseRunning = () => drive('pause', target => target.running || target.run?.state === 'running');
  const runEnabled = () => drive('run', target => !(target.running || target.run?.state === 'running'));
  return { targets, working, runEnabled, pauseRunning };
}
