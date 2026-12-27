import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  assertBinaryHasSignalingUrl,
  crate as pairingCrate,
  requireFile,
  root,
  rustToolchain,
  targetDirectory,
  validateSignalingUrl,
  workspaceManifest,
} from './native-build-common.mjs';

if (process.platform !== 'darwin') throw new Error('iOS native build requires the Apple SDK on macOS.');
// shortcut: ExpoModulesJSI57.1.1 misses Swift's __ObjC:: spelling; remove when upstream fixes its cleanup.
const jsiDirectory = join(root, 'node_modules/expo-modules-jsi');
const jsiScript = requireFile(join(jsiDirectory, 'apple/scripts/build-xcframework.sh'));
const jsiSource = readFileSync(jsiScript, 'utf8');
const oldCleanup = '/^extension __ObjC\\./,/^}/d';
const newCleanup = '/^extension __ObjC[.:]/,/^}/d';
if (jsiSource.includes(oldCleanup)) {
  assert.equal(JSON.parse(readFileSync(join(jsiDirectory, 'package.json'), 'utf8')).version, '57.1.1',
    'Review the ExpoModulesJSI compatibility workaround for this version');
  assert.equal(jsiSource.split(oldCleanup).length, 2, 'Unexpected ExpoModulesJSI cleanup script');
  writeFileSync(jsiScript, jsiSource.replace(oldCleanup, newCleanup));
} else assert(jsiSource.includes(newCleanup), 'Unrecognized ExpoModulesJSI interface cleanup');

function run(command, args, env = {}, capture = false) {
  const result = spawnSync(command, args, {
    cwd: root,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: capture ? 'pipe' : 'inherit',
  });
  if (result.error || result.status !== 0) {
    throw new Error(`${command} failed (${result.error?.code ?? result.status}); no iOS package accepted.`);
  }
  return result.stdout?.trim() ?? '';
}

const debugProfile = process.argv.includes('--debug');
const profile = debugProfile ? 'debug' : 'release';
const useSmb = process.env.KLODA_SMB_NATIVE !== '0';
const useSftp = process.env.KLODA_SFTP_NATIVE !== '0';
const useFtps = process.env.KLODA_FTPS_NATIVE !== '0';
const useS3 = process.env.KLODA_S3_NATIVE === '1' || process.argv.includes('--s3');
const features = [
  'ios-ffi',
  ...(useSmb ? ['smb'] : []),
  ...(useSftp ? ['sftp'] : []),
  ...(useFtps ? ['ftps'] : []),
  ...(useS3 ? ['s3'] : []),
].join(',');

validateSignalingUrl({ required: process.env.KLODA_ALLOW_EMPTY_SIGNALING !== '1' });
const compiler = requireFile(run('rustup', ['which', '--toolchain', rustToolchain, 'rustc'], {}, true), true);
const simulator = process.arch === 'arm64' ? 'aarch64-apple-ios-sim' : 'x86_64-apple-ios';
assert(['arm64', 'x64'].includes(process.arch), 'Unsupported build host architecture');

const symbols = [
  ...[
    'open', 'request', 'suspend', 'set_foreground', 'transfer', 'set_device_name',
    'set_cellular_allowed', 'set_remote_enabled', 'reply_free', 'background_begin',
    'background_end', 'background_transfer', 'lan_with_socket', 'lan_current', 'lan_connect',
    'lan_lease_open', 'lan_lease_check', 'lan_lease_connect', 'lan_lease_close',
  ].map((s) => `kloda_ios_${s}`),
  ...['create', 'next_action', 'report_outcome', 'destroy', 'eval'].map((s) => `kloda_sync_engine_${s}`),
  ...(useSmb ? ['kloda_smb_publish', 'kloda_smb_publish_bound', 'kloda_smb_read_bound', 'kloda_smb_session_open', 'kloda_smb_session_publish', 'kloda_smb_session_close'] : []),
  ...(useSftp ? ['kloda_sftp_publish_bound', 'kloda_sftp_read_bound', 'kloda_sftp_probe_fingerprint', 'kloda_sftp_session_open', 'kloda_sftp_session_publish', 'kloda_sftp_session_close'] : []),
  ...(useFtps ? ['kloda_ftps_publish_bound', 'kloda_ftps_read_bound', 'kloda_ftps_session_open', 'kloda_ftps_session_publish', 'kloda_ftps_session_close'] : []),
  ...(useS3 ? ['kloda_s3_json_v1'] : []),
];
const forbiddenMarkers = ['owned_fixture_marker', 'kloda_ftps_owned_fixture', 'fixture_ca'];

const libraries = [];
for (const [target, sdk] of [['aarch64-apple-ios', 'iphoneos'], [simulator, 'iphonesimulator']]) {
  const sdkRoot = run('xcrun', ['--sdk', sdk, '--show-sdk-path'], {}, true);
  run('rustup', [
    'run', rustToolchain, 'cargo', 'rustc', '--locked', '--no-default-features',
    ...(debugProfile ? [] : ['--release']),
    '--manifest-path', workspaceManifest,
    '--target-dir', targetDirectory,
    '-p', 'kloda_core',
    '--features', features,
    '--target', target,
    '--lib', '--crate-type', 'staticlib',
  ], { RUSTC: compiler, SDKROOT: sdkRoot, IPHONEOS_DEPLOYMENT_TARGET: '16.4' });
  const library = requireFile(join(targetDirectory, target, profile, 'libkloda_core.a'));
  const exports = run('xcrun', ['nm', '--no-llvm-bc', '-gU', library], {}, true);
  for (const marker of forbiddenMarkers) {
    assert(!exports.includes(marker), `Forbidden fixture symbol ${marker} in ${target} libkloda_core.a`);
  }
  for (const symbol of symbols) {
    assert(new RegExp(`\\b_${symbol}\\b`).test(exports), `Missing ABI export ${symbol} in ${target}`);
  }
  if (target === 'aarch64-apple-ios') {
    assertBinaryHasSignalingUrl(library, 'iOS device libkloda_core.a');
  }
  libraries.push({ target, sdk, library });
}

const output = mkdtempSync(join(targetDirectory, 'ios-core-'));
const headers = join(output, 'headers');
mkdirSync(headers, { recursive: true });
copyFileSync(requireFile(join(pairingCrate, 'apple/include/KlodaPairingNative.h')), join(headers, 'KlodaPairingNative.h'));
copyFileSync(requireFile(join(root, 'packages/sync-engine/include/kloda_sync_engine.h')), join(headers, 'kloda_sync_engine.h'));
if (useSmb) copyFileSync(requireFile(join(root, 'packages/storage-native/include/kloda_smb.h')), join(headers, 'kloda_smb.h'));
if (useSftp) copyFileSync(requireFile(join(root, 'packages/sftp-native/include/kloda_sftp.h')), join(headers, 'kloda_sftp.h'));
if (useFtps) copyFileSync(requireFile(join(root, 'packages/ftps-native/include/kloda_ftps.h')), join(headers, 'kloda_ftps.h'));
if (useS3) copyFileSync(requireFile(join(root, 'packages/s3-native/include/kloda_s3.h')), join(headers, 'kloda_s3.h'));

const framework = join(output, 'KlodaCore.xcframework');
run('xcodebuild', ['-create-xcframework', ...libraries.flatMap(({ library }) => ['-library', library, '-headers', headers]), '-output', framework]);
requireFile(join(framework, 'Info.plist'));

const published = join(root, 'apps/mobile/modules/native/ios/NativeCore');
const staged = join(output, 'pod-package');
cpSync(framework, join(staged, 'KlodaCore.xcframework'), { recursive: true });
for (const name of ['IosPairingReply.swift', 'IosPairingNativeCall.swift']) {
  copyFileSync(requireFile(join(pairingCrate, 'apple', name)), join(staged, name));
}
copyFileSync(join(headers, 'KlodaPairingNative.h'), join(staged, 'KlodaPairingNative.h'));
writeFileSync(join(staged, '.kloda-generated-native'), 'Generated by tools/build-native-ios.mjs\n');

const previous = join(output, 'previous-pod-package');
let moved = false;
if (existsSync(published)) {
  assert(lstatSync(published).isSymbolicLink() || existsSync(join(published, '.kloda-generated-native')),
    'Refusing to replace an unrecognized NativeCore directory');
  renameSync(published, previous);
  moved = true;
}
try { renameSync(staged, published); }
catch (error) { if (moved) renameSync(previous, published); throw error; }

for (const legacyDir of ['NativePairing', 'NativeStorage', 'NativeSftp', 'NativeFtps', 'NativeS3']) {
  const full = join(root, 'apps/mobile/modules/native/ios', legacyDir);
  if (existsSync(full)) rmSync(full, { recursive: true, force: true });
}

writeFileSync(join(output, 'build.json'), JSON.stringify({
  profile,
  features,
  minimumIos: '16.4',
  targetSlices: libraries.map(({ target, sdk }) => ({ target, sdk })),
  exports: symbols,
  framework,
  published,
}, null, 2) + '\n');
console.log(`KLODA_CORE_IOS_PASS ${framework}`);
