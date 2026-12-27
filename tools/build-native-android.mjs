import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  assertBinaryHasSignalingUrl,
  buildCargo,
  packageLibrary,
  requireFile,
  root,
  targetDirectory,
  validateSignalingUrl,
} from './native-build-common.mjs';

const ndkVersion = '27.1.12297006';
const api = 24;
const hosts = { darwin: 'darwin-x86_64', linux: 'linux-x86_64', win32: 'windows-x86_64' };
const host = hosts[process.platform];
if (!host || !['x64', 'arm64'].includes(process.arch)) {
  throw new Error(`Unsupported Android native build host: ${process.platform}-${process.arch}`);
}
const sdk = process.env.ANDROID_SDK_ROOT || process.env.ANDROID_HOME
  || (process.platform === 'darwin' ? join(homedir(), 'Library/Android/sdk') : undefined);
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const suppliedNdk = args[0] || process.env.ANDROID_NDK_HOME || process.env.ANDROID_NDK_ROOT;
if (!suppliedNdk && !sdk) throw new Error('Set ANDROID_SDK_ROOT or ANDROID_NDK_HOME to the installed NDK 27.1.12297006.');
const ndk = resolve(suppliedNdk || join(sdk, 'ndk', ndkVersion));
const properties = readFileSync(requireFile(join(ndk, 'source.properties')), 'utf8');
if (!/^Pkg\.Revision\s*=\s*27\.1\.12297006\s*$/m.test(properties)) {
  throw new Error(`Expected Android NDK ${ndkVersion}: ${ndk}`);
}
const bin = join(ndk, 'toolchains/llvm/prebuilt', host, 'bin');
const executableSuffix = process.platform === 'win32' ? '.exe' : '';
const clangSuffix = process.platform === 'win32' ? '.cmd' : '';
const ar = requireFile(join(bin, `llvm-ar${executableSuffix}`), true);
const readelf = requireFile(join(bin, `llvm-readelf${executableSuffix}`), true);
const nm = requireFile(join(bin, `llvm-nm${executableSuffix}`), true);

const useSmb = process.env.KLODA_SMB_NATIVE !== '0';
const useSftp = process.env.KLODA_SFTP_NATIVE !== '0';
const useFtps = process.env.KLODA_FTPS_NATIVE !== '0';
const useS3 = process.env.KLODA_S3_NATIVE === '1' || process.argv.includes('--s3');
const features = [
  'android-jni',
  ...(useSmb ? ['smb'] : []),
  ...(useSftp ? ['sftp'] : []),
  ...(useFtps ? ['ftps'] : []),
  ...(useS3 ? ['s3'] : []),
].join(',');

const targets = [
  ['arm64-v8a', 'aarch64-linux-android', 'aarch64-linux-android'],
  ['armeabi-v7a', 'armv7-linux-androideabi', 'armv7a-linux-androideabi'],
  ['x86_64', 'x86_64-linux-android', 'x86_64-linux-android'],
  ['x86', 'i686-linux-android', 'i686-linux-android'],
];

const expectedExports = [
  ...[
    'open', 'status', 'scan', 'approve', 'deny', 'cancel', 'resume', 'removePairing',
    'transfer', 'setForeground', 'setDeviceName', 'setCellularAllowed', 'setRemoteEnabled', 'close',
  ].map((n) => `Java_com_kloda_sync_KlodaPairingJni_${n}`),
  ...['create', 'nextAction', 'reportOutcome', 'destroy', 'eval'].map((n) => `Java_com_kloda_sync_SyncEngineJni_${n}`),
  ...(useSmb ? ['publish', 'publishBound', 'readBound', 'openSession', 'publishSession', 'closeSession'].map((n) => `Java_com_kloda_sync_SmbNativeEngine_${n}`) : []),
  ...(useSftp ? ['publishBound', 'readBound', 'probeFingerprint', 'openSession', 'publishSession', 'closeSession'].map((n) => `Java_com_kloda_sync_SftpNativeEngine_${n}`) : []),
  ...(useFtps ? ['publishBound', 'readBound', 'openSession', 'publishSession', 'closeSession'].map((n) => `Java_com_kloda_sync_FtpsNativeEngine_${n}`) : []),
  ...(useS3 ? ['Java_com_kloda_sync_S3NativeEngine_process'] : []),
];
const forbiddenMarkers = ['owned_fixture_marker', 'kloda_ftps_owned_fixture', 'fixture_ca'];
const legacyLibs = [
  'libkloda_pairing_native.so',
  'libkloda_storage_native.so',
  'libkloda_sftp_native.so',
  'libkloda_ftps_native.so',
  'libkloda_s3_native.so',
];

function capture(command, cmdArgs) {
  const result = spawnSync(command, cmdArgs, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(`Tool failed: ${command}`);
  return result.stdout;
}

validateSignalingUrl({ required: process.env.KLODA_ALLOW_EMPTY_SIGNALING !== '1' });
const compilers = targets.map(([abi, target, compiler]) => ({
  abi,
  target,
  cc: requireFile(join(bin, `${compiler}${api}-clang${clangSuffix}`), true),
  cxx: requireFile(join(bin, `${compiler}${api}-clang++${clangSuffix}`), true),
}));

for (const { abi, target, cc, cxx } of compilers) {
  const key = target.replaceAll('-', '_');
  buildCargo(['-p', 'kloda_core', '--features', features, '--target', target], {
    [`CARGO_TARGET_${key.toUpperCase()}_LINKER`]: cc,
    [`CC_${key}`]: cc,
    [`CXX_${key}`]: cxx,
    [`AR_${key}`]: ar,
    ANDROID_NDK_HOME: ndk,
  });
  const source = requireFile(join(targetDirectory, target, 'release/libkloda_core.so'));
  const headers = capture(readelf, ['--program-headers', '--wide', source]);
  const alignments = headers.split('\n').filter((line) => /^\s*LOAD\s/.test(line)).map((line) => Number(line.trim().split(/\s+/).at(-1)));
  if (!alignments.length || alignments.some((v) => !Number.isSafeInteger(v) || v < 16384)) {
    throw new Error(`${abi}: libkloda_core.so ELF LOAD alignment below 16KB`);
  }
  const symbolOut = capture(nm, ['--dynamic', '--defined-only', source]);
  const names = new Set(symbolOut.split('\n').map((line) => line.trim().split(/\s+/).at(-1)));
  for (const marker of forbiddenMarkers) {
    if (symbolOut.includes(marker)) throw new Error(`${abi}: forbidden fixture symbol ${marker} in libkloda_core.so`);
  }
  const missing = expectedExports.filter((sym) => !names.has(sym));
  if (missing.length > 0) throw new Error(`${abi}: missing libkloda_core.so exports: ${missing.join(', ')}`);
  assertBinaryHasSignalingUrl(source, `Android ${abi} libkloda_core.so`);

  const abiDir = join(root, 'apps/mobile/modules/native/android/src/main/jniLibs', abi);
  packageLibrary(source, join(abiDir, 'libkloda_core.so'));
  for (const legacy of legacyLibs) {
    const legacyPath = join(abiDir, legacy);
    if (existsSync(legacyPath)) rmSync(legacyPath, { force: true });
  }
}
console.log(`KLODA_CORE_ANDROID_PASS features=${features}`);
