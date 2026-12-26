import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertBinaryHasSignalingUrl } from './native-build-common.mjs';

if (process.platform !== 'darwin') {
  throw new Error('macOS release verification must run on macOS.');
}

const root = fileURLToPath(new URL('../', import.meta.url));
const desktop = join(root, 'apps/desktop');
const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'));
const macosDir = join(desktop, 'dist/release/macos');
const masDir = join(desktop, 'dist/release/mas');

function run(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function runCombined(cmd, args) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} exited with ${res.status}: ${combined}`);
  }
  return combined;
}

function extractPlistKey(xml, keyPath, format = 'raw') {
  return execFileSync('/usr/bin/plutil', ['-extract', keyPath, format, '-o', '-', '-'], {
    input: xml,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}

function readProvisionProfile(profilePath) {
  const xml = execFileSync('/usr/bin/security', ['cms', '-D', '-i', profilePath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    appId: extractPlistKey(xml, 'Entitlements.com\\.apple\\.application-identifier'),
    expirationDate: extractPlistKey(xml, 'ExpirationDate'),
    platform0: extractPlistKey(xml, 'Platform.0'),
    provisionsAllDevices: (() => {
      try {
        return extractPlistKey(xml, 'ProvisionsAllDevices') === 'true';
      } catch {
        return false;
      }
    })(),
  };
}

function readEntitlements(appPath) {
  const xml = execFileSync('/usr/bin/codesign', ['-d', '--entitlements', ':-', appPath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const json = execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', '-'], {
    input: xml,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return JSON.parse(json);
}

function assertNotExpired(profile, label) {
  const exp = profile.expirationDate;
  assert(exp, `${label}: missing ExpirationDate in embedded.provisionprofile`);
  const expiresAt = Date.parse(exp);
  assert(Number.isFinite(expiresAt) && expiresAt > Date.now(), `${label}: provisioning profile expired (${exp})`);
}

function assertNoTestCaMarkers(nodeAddonPath) {
  const bytes = readFileSync(nodeAddonPath);
  for (const marker of ['Kloda Test CA', 'kloda-test-ca', 'TEST_CA_FIXTURE']) {
    assert(!bytes.includes(marker), `Release native addon ${nodeAddonPath} contains test CA marker: ${marker}`);
  }
}

let verifiedTargets = 0;

// 1. Developer ID .app + .dmg
const devApp = join(macosDir, 'Kloda.app');
if (existsSync(devApp)) {
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', devApp]);
  const spctlOut = runCombined('/usr/sbin/spctl', ['-a', '-vvv', '-t', 'exec', devApp]);
  assert(spctlOut.includes('Notarized Developer ID') || spctlOut.includes('accepted'), `spctl did not accept ${devApp}: ${spctlOut}`);

  const entitlements = readEntitlements(devApp);
  assert.equal(entitlements['com.apple.application-identifier'], 'R8V4X34MFG.com.kloda.desktop');
  assert(Array.isArray(entitlements['keychain-access-groups']) && entitlements['keychain-access-groups'].includes('R8V4X34MFG.com.kloda.desktop'));

  const profilePath = join(devApp, 'Contents/embedded.provisionprofile');
  assert(existsSync(profilePath), 'Missing embedded.provisionprofile in Developer ID Kloda.app');
  const profile = readProvisionProfile(profilePath);
  assert.equal(profile.provisionsAllDevices, true, 'Developer ID profile must have ProvisionsAllDevices=true');
  assert.equal(profile.appId, 'R8V4X34MFG.com.kloda.desktop');
  assertNotExpired(profile, 'Developer ID');

  const binArch = run('/usr/bin/lipo', ['-info', join(devApp, 'Contents/MacOS/Kloda')]);
  const nativeAddon = join(devApp, 'Contents/Resources/app/dist/native/kloda_pairing.node');
  const addonArch = run('/usr/bin/lipo', ['-info', nativeAddon]);
  assert(binArch.includes('arm64') && addonArch.includes('arm64'), `Expected arm64 Mach-O binaries: ${binArch} / ${addonArch}`);
  assertNoTestCaMarkers(nativeAddon);
  assertBinaryHasSignalingUrl(nativeAddon, 'Developer ID kloda_pairing.node');

  const dmgName = readdirSync(macosDir).find((name) => name === `Kloda-${pkg.version}-macos-arm64.dmg`)
    ?? readdirSync(macosDir).find((name) => /^Kloda-.*-macos-arm64\.dmg$/.test(name));
  const dmgPath = dmgName ? join(macosDir, dmgName) : null;
  if (dmgPath && existsSync(dmgPath)) {
    run('/usr/bin/xcrun', ['stapler', 'validate', dmgPath]);
    const mountDir = mkdtempSync(join(tmpdir(), 'kloda-dmg-verify-'));
    try {
      run('/usr/bin/hdiutil', ['attach', dmgPath, '-nobrowse', '-readonly', '-mountpoint', mountDir]);
      const mountedApp = join(mountDir, 'Kloda.app');
      assert(existsSync(mountedApp), 'Mounted DMG missing Kloda.app');
      run('/usr/bin/codesign', ['--verify', '--deep', '--strict', mountedApp]);
    } finally {
      try { run('/usr/bin/hdiutil', ['detach', mountDir, '-force']); } catch { /* ignore */ }
      rmSync(mountDir, { recursive: true, force: true });
    }
  }
  console.log(`MACOS_DEV_ID_VERIFIED ${devApp} (${binArch.split(':').pop()?.trim()})`);
  verifiedTargets += 1;
}

// 2. Mac App Store .app + .pkg
const masApp = join(masDir, 'Kloda.app');
if (existsSync(masApp)) {
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', masApp]);
  const entitlements = readEntitlements(masApp);
  assert.equal(entitlements['com.apple.security.app-sandbox'], true, 'MAS app must enable App Sandbox');
  assert.equal(entitlements['com.apple.security.files.bookmarks.app-scope'], true, 'MAS app must enable app-scope bookmarks');
  assert.equal(entitlements['com.apple.application-identifier'], 'R8V4X34MFG.com.kloda.desktop');
  assert(Array.isArray(entitlements['keychain-access-groups']) && entitlements['keychain-access-groups'].includes('R8V4X34MFG.com.kloda.desktop'));

  const profilePath = join(masApp, 'Contents/embedded.provisionprofile');
  assert(existsSync(profilePath), 'Missing embedded.provisionprofile in MAS Kloda.app');
  const profile = readProvisionProfile(profilePath);
  assert.equal(profile.platform0, 'OSX', 'MAS profile Platform must include OSX');
  assertNotExpired(profile, 'MAS');

  const nativeAddon = join(masApp, 'Contents/Resources/app/dist/native/kloda_pairing.node');
  assertNoTestCaMarkers(nativeAddon);
  assertBinaryHasSignalingUrl(nativeAddon, 'MAS kloda_pairing.node');

  const pkgName = readdirSync(masDir).find((name) => name === `Kloda-${pkg.version}-mas-arm64.pkg`)
    ?? readdirSync(masDir).find((name) => /^Kloda-.*-mas-arm64\.pkg$/.test(name));
  const pkgPath = pkgName ? join(masDir, pkgName) : null;
  if (pkgPath && existsSync(pkgPath)) {
    const pkgSig = runCombined('/usr/sbin/pkgutil', ['--check-signature', pkgPath]);
    assert(pkgSig.includes('3rd Party Mac Developer Installer'), `Unexpected MAS pkg signature: ${pkgSig}`);
  }
  console.log(`MACOS_MAS_VERIFIED ${masApp}`);
  verifiedTargets += 1;
}

assert(verifiedTargets > 0, 'No packaged macOS (.app / .dmg / .pkg) artifacts found under apps/desktop/dist/release/{macos,mas}.');
console.log('MACOS_RELEASE_GATE_OK');
