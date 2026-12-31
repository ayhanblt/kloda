import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertBinaryHasSignalingUrl } from './native-build-common.mjs';

if (process.platform !== 'darwin') {
  throw new Error('iOS release verification must run on macOS.');
}

const root = fileURLToPath(new URL('../', import.meta.url));
const iosAppDir = join(root, 'apps/mobile/ios/KlodaSecurePhotosSync');
const nativeModulesIosDir = join(root, 'apps/mobile/modules/native/ios');
const infoPlistPath = join(iosAppDir, 'Info.plist');
const privacyPlistPath = join(iosAppDir, 'PrivacyInfo.xcprivacy');
const appDelegatePath = join(iosAppDir, 'AppDelegate.swift');
const appJsonPath = join(root, 'apps/mobile/app.json');
const pbxprojPath = join(root, 'apps/mobile/ios/KlodaSecurePhotosSync.xcodeproj/project.pbxproj');

function parseArgs(argv) {
  let appPath = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--app') {
      appPath = argv[i + 1] ?? null;
      assert(appPath, '--app requires a path to KlodaSecurePhotosSync.app');
      i += 1;
    } else if (arg.startsWith('--app=')) {
      appPath = arg.slice('--app='.length);
      assert(appPath, '--app= requires a non-empty path');
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { appPath };
}

function readPlistAsJson(plistPath) {
  const out = execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plistPath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(out);
}

function lintPlist(plistPath) {
  execFileSync('/usr/bin/plutil', ['-lint', '-s', plistPath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function walkFiles(dir, extensions) {
  const results = [];
  if (!existsSync(dir)) return results;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, extensions));
    } else if (!extensions || extensions.has(extname(entry.name))) {
      results.push(full);
    }
  }
  return results;
}

function assertSceneManifest(manifest, sourceLabel) {
  assert(manifest && typeof manifest === 'object', `${sourceLabel}: missing UIApplicationSceneManifest`);
  const configs = manifest.UISceneConfigurations;
  assert(configs && typeof configs === 'object', `${sourceLabel}: missing UISceneConfigurations`);
  const roles = configs.UIWindowSceneSessionRoleApplication;
  assert(Array.isArray(roles) && roles.length > 0, `${sourceLabel}: UIWindowSceneSessionRoleApplication must be a non-empty array`);
  const hasDelegate = roles.some(
    (entry) => entry && typeof entry.UISceneDelegateClassName === 'string' && entry.UISceneDelegateClassName.trim().length > 0,
  );
  assert(hasDelegate, `${sourceLabel}: UIWindowSceneSessionRoleApplication must define a non-empty UISceneDelegateClassName`);
}

const failures = [];
function check(label, fn) {
  try {
    fn();
    console.log(`[PASS] ${label}`);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[FAIL] ${label}: ${message}`);
    failures.push(`${label}: ${message}`);
  }
}

const { appPath } = parseArgs(process.argv.slice(2));

check('Info.plist UIApplicationSceneManifest', () => {
  assert(existsSync(infoPlistPath), `Missing ${infoPlistPath}`);
  const plist = readPlistAsJson(infoPlistPath);
  assertSceneManifest(plist.UIApplicationSceneManifest, 'Info.plist');
});

check('app.json UIApplicationSceneManifest', () => {
  assert(existsSync(appJsonPath), `Missing ${appJsonPath}`);
  const appJson = JSON.parse(readFileSync(appJsonPath, 'utf8'));
  assertSceneManifest(appJson?.expo?.ios?.infoPlist?.UIApplicationSceneManifest, 'app.json');
});

check('AppDelegate.swift UIScene lifecycle', () => {
  assert(existsSync(appDelegatePath), `Missing ${appDelegatePath}`);
  const src = readFileSync(appDelegatePath, 'utf8');
  assert(src.includes('ExpoReactNativeFactoryProvider'), 'AppDelegate.swift must conform to ExpoReactNativeFactoryProvider');
  assert(src.includes('ExpoAppSceneDelegate'), 'AppDelegate.swift must reference ExpoAppSceneDelegate');
  assert(!src.includes('UIWindow(frame: UIScreen.main.bounds)'), 'AppDelegate.swift must not contain legacy UIWindow(frame: UIScreen.main.bounds)');
});

check('Forbidden legacy iOS window patterns', () => {
  const codeExts = new Set(['.swift', '.m', '.mm', '.h']);
  const files = [
    ...walkFiles(iosAppDir, codeExts),
    ...walkFiles(nativeModulesIosDir, codeExts),
  ];
  assert(files.length > 0, 'No iOS source files found to scan');
  const forbidden = ['UIWindow(frame: UIScreen.main.bounds)', 'UIApplication.shared.keyWindow'];
  const hits = [];
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    for (const pattern of forbidden) {
      if (content.includes(pattern)) {
        hits.push(`${relative(root, file)} (${pattern})`);
      }
    }
  }
  assert.equal(hits.length, 0, `Forbidden legacy patterns found: ${hits.join(', ')}`);
});

check('PrivacyInfo.xcprivacy valid XML plist', () => {
  assert(existsSync(privacyPlistPath), `Missing ${privacyPlistPath}`);
  const xml = readFileSync(privacyPlistPath, 'utf8');
  assert(xml.includes('<?xml') && xml.includes('<plist'), 'PrivacyInfo.xcprivacy must be an XML plist');
  lintPlist(privacyPlistPath);
});

check('Tracking declaration consistency (PrivacyInfo vs Info.plist & app.json)', () => {
  const privacyPlist = readPlistAsJson(privacyPlistPath);
  const infoPlist = readPlistAsJson(infoPlistPath);
  const appJson = JSON.parse(readFileSync(appJsonPath, 'utf8'));
  const trackingEnabled = privacyPlist.NSPrivacyTracking === true;
  const plugins = Array.isArray(appJson?.expo?.plugins) ? appJson.expo.plugins : [];
  const adsPlugin = plugins.find(
    (entry) => Array.isArray(entry) && entry[0] === 'react-native-google-mobile-ads',
  );
  const adsPluginOpts = adsPlugin && typeof adsPlugin[1] === 'object' ? adsPlugin[1] : null;

  if (!trackingEnabled) {
    assert(
      !('NSUserTrackingUsageDescription' in infoPlist),
      'Info.plist must not declare NSUserTrackingUsageDescription when NSPrivacyTracking is false',
    );
    assert(
      !('NSUserTrackingUsageDescription' in (appJson?.expo?.ios?.infoPlist ?? {})),
      'app.json expo.ios.infoPlist must not declare NSUserTrackingUsageDescription when NSPrivacyTracking is false',
    );
    assert(
      !adsPluginOpts?.userTrackingUsageDescription,
      'app.json react-native-google-mobile-ads plugin must not set userTrackingUsageDescription when NSPrivacyTracking is false',
    );
  } else {
    const usage = infoPlist.NSUserTrackingUsageDescription;
    assert(
      typeof usage === 'string' && usage.trim().length > 0,
      'Info.plist must define a non-empty NSUserTrackingUsageDescription when NSPrivacyTracking is true',
    );
  }
});

check('Info.plist required usage descriptions and ATS', () => {
  const plist = readPlistAsJson(infoPlistPath);
  const requiredKeys = [
    'NSCameraUsageDescription',
    'NSPhotoLibraryUsageDescription',
    'NSLocalNetworkUsageDescription',
    'NSFaceIDUsageDescription',
  ];
  for (const key of requiredKeys) {
    const val = plist[key];
    assert(typeof val === 'string' && val.trim().length > 0, `Info.plist missing or empty ${key}`);
  }
  const ats = plist.NSAppTransportSecurity;
  assert(ats && typeof ats === 'object', 'Info.plist missing NSAppTransportSecurity');
  assert.equal(ats.NSAllowsArbitraryLoads, false, 'NSAppTransportSecurity.NSAllowsArbitraryLoads must be false');
});

check('No test/fixture CA markers in release configs', () => {
  const markers = ['Kloda Test CA', 'kloda-test-ca', 'TEST_CA_FIXTURE'];
  const xcconfigs = readdirSync(join(root, 'apps/mobile/ios'))
    .filter((name) => name.endsWith('.xcconfig'))
    .map((name) => join(root, 'apps/mobile/ios', name));
  const filesToCheck = [
    ...walkFiles(iosAppDir),
    ...(existsSync(pbxprojPath) ? [pbxprojPath] : []),
    ...xcconfigs,
  ];
  const hits = [];
  for (const file of filesToCheck) {
    if (!statSync(file).isFile()) continue;
    const content = readFileSync(file, 'utf8');
    for (const marker of markers) {
      if (content.includes(marker)) {
        hits.push(`${relative(root, file)} (${marker})`);
      }
    }
  }
  assert.equal(hits.length, 0, `Test CA markers found in release configs: ${hits.join(', ')}`);
});

check('iOS native core signaling URL embedded', () => {
  const deviceLib = join(
    nativeModulesIosDir,
    'NativeCore/KlodaCore.xcframework/ios-arm64/libkloda_core.a',
  );
  if (existsSync(deviceLib)) {
    assertBinaryHasSignalingUrl(deviceLib, 'iOS device libkloda_core.a');
  }
});

if (appPath) {
  check(`Built .app Info.plist (${appPath})`, () => {
    assert(existsSync(appPath), `Built .app not found at ${appPath}`);
    const builtInfoPlist = join(appPath, 'Info.plist');
    assert(existsSync(builtInfoPlist), `Compiled Info.plist missing at ${builtInfoPlist}`);
    const plist = readPlistAsJson(builtInfoPlist);

    const gadId = plist.GADApplicationIdentifier;
    assert(
      typeof gadId === 'string' && gadId.trim().length > 0 && !gadId.includes('$('),
      `Compiled Info.plist GADApplicationIdentifier is missing or unexpanded: ${String(gadId)}`,
    );

    assertSceneManifest(plist.UIApplicationSceneManifest, 'Built .app Info.plist');

    const privacyPlist = readPlistAsJson(privacyPlistPath);
    if (privacyPlist.NSPrivacyTracking !== true) {
      assert(
        !('NSUserTrackingUsageDescription' in plist),
        'Compiled Info.plist must not declare NSUserTrackingUsageDescription when NSPrivacyTracking is false',
      );
    }

    const bundleVersion = plist.CFBundleVersion;
    assert(
      typeof bundleVersion === 'string' && /^\d+(\.\d+)*$/.test(bundleVersion.trim()),
      `Compiled Info.plist CFBundleVersion is invalid: ${String(bundleVersion)}`,
    );

    const binPath = join(appPath, 'KlodaSecurePhotosSync');
    if (existsSync(binPath)) {
      const binBytes = readFileSync(binPath);
      for (const marker of ['Kloda Test CA', 'kloda-test-ca', 'TEST_CA_FIXTURE']) {
        assert(!binBytes.includes(marker), `Built binary contains test CA marker: ${marker}`);
      }
      assertBinaryHasSignalingUrl(binPath, 'Built iOS app binary');
    }
  });
}

if (failures.length > 0) {
  console.error(`\nIOS_RELEASE_GATE_FAILED (${failures.length} check(s) failed)`);
  process.exit(1);
}

console.log('\nIOS_RELEASE_GATE_OK');
