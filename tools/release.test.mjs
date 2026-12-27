import assert from 'node:assert/strict';
import test from 'node:test';
import { applyVersionUpdates, bumpSemver, parseTargets, planCommands } from './release.mjs';

const FIXTURES = {
  appJson: JSON.stringify({ expo: { name: 'Kloda', version: '1.0.2' } }, null, 2),
  mobilePkg: JSON.stringify({ name: '@kloda/mobile', version: '1.0.2' }, null, 2),
  androidGradle: 'defaultConfig {\n  versionCode 3\n  versionName "1.0.2"\n}\n',
  iosPlist: '<key>CFBundleShortVersionString</key>\n<string>1.0.2</string>\n<key>CFBundleVersion</key>\n<string>1</string>\n',
  iosPbxproj: [
    'CURRENT_PROJECT_VERSION = 1;',
    'MARKETING_VERSION = 1.0.2;',
    'CURRENT_PROJECT_VERSION = 1;',
    'MARKETING_VERSION = 1.0.2;',
  ].join('\n'),
  desktopPkg: JSON.stringify({ name: '@kloda/desktop', version: '1.0.5' }, null, 2),
  installerIss: '#define MyAppVersion "1.0.5"\n',
};

test('parseTargets expands shortcuts, deduplicates, and rejects unknown names', () => {
  assert.deepEqual(parseTargets('all'), ['android', 'ios', 'macos', 'windows']);
  assert.deepEqual(parseTargets('desktop,android,macos'), ['android', 'macos', 'windows']);
  assert.deepEqual(parseTargets('mobile'), ['android', 'ios']);
  assert.throws(() => parseTargets('linux'));
  assert.throws(() => parseTargets(''));
});

test('bumpSemver handles patch, minor, major, none, and rejects bad values', () => {
  assert.equal(bumpSemver('1.0.2', 'none'), '1.0.2');
  assert.equal(bumpSemver('1.0.2', 'patch'), '1.0.3');
  assert.equal(bumpSemver('1.0.2', 'minor'), '1.1.0');
  assert.equal(bumpSemver('1.0.2', 'major'), '2.0.0');
  assert.throws(() => bumpSemver('1.0', 'patch'));
});

test('applyVersionUpdates bumps mobile and desktop tracks cleanly', () => {
  const { updated, summary } = applyVersionUpdates(FIXTURES, {
    targets: ['android', 'ios', 'macos', 'windows'],
    bump: 'patch',
  });
  assert.equal(summary.mobile.to, '1.0.3');
  assert.equal(summary.mobile.androidCode, '3 -> 4');
  assert.equal(summary.mobile.iosBuild, '1 -> 2');
  assert.equal(summary.desktop.to, '1.0.6');
  assert.equal(summary.desktop.msix, '1.0.6.0');
  assert.equal(JSON.parse(updated.appJson).expo.version, '1.0.3');
  assert.equal(JSON.parse(updated.mobilePkg).version, '1.0.3');
  assert.match(updated.androidGradle, /versionCode 4/);
  assert.match(updated.androidGradle, /versionName "1\.0\.3"/);
  assert.match(updated.iosPlist, /<string>1\.0\.3<\/string>/);
  assert.match(updated.iosPlist, /<key>CFBundleVersion<\/key>\s*<string>2<\/string>/);
  assert.equal((updated.iosPbxproj.match(/MARKETING_VERSION = 1\.0\.3;/g) || []).length, 2);
  assert.equal((updated.iosPbxproj.match(/CURRENT_PROJECT_VERSION = 2;/g) || []).length, 2);
  assert.equal(JSON.parse(updated.desktopPkg).version, '1.0.6');
  assert.match(updated.installerIss, /#define MyAppVersion "1\.0\.6"/);
});

test('applyVersionUpdates leaves untouched track unmodified', () => {
  const { updated, summary } = applyVersionUpdates(FIXTURES, {
    targets: ['windows'],
    bump: 'minor',
  });
  assert.equal(summary.mobile, undefined);
  assert.equal(updated.appJson, FIXTURES.appJson);
  assert.equal(summary.desktop.to, '1.1.0');
  assert.equal(JSON.parse(updated.desktopPkg).version, '1.1.0');
});

test('planCommands defaults Windows to Option A (download + immediate artifact purge)', () => {
  const steps = planCommands({
    targets: ['android', 'ios', 'macos', 'windows'],
    desktopVersion: '1.0.6',
    withApk: true,
  });
  assert(steps.some((s) => s.target === 'mobile-common' && s.args?.includes('tools/render-doppler-configs.mjs')));
  assert(steps.some((s) => s.target === 'android' && s.args?.includes('bundleRelease')));
  assert(steps.some((s) => s.target === 'android' && s.args?.includes('assembleRelease')));
  assert(steps.some((s) => s.target === 'ios' && s.args?.includes('archive')));
  assert(steps.some((s) => s.target === 'macos' && s.args?.includes('package:mas')));
  const winDispatch = steps.find((s) => s.target === 'windows' && s.cmd === 'gh');
  assert(winDispatch);
  assert(winDispatch.args.includes('version_msix=1.0.6.0'));
  assert(winDispatch.args.includes('publish_store=false'));
  assert(winDispatch.args.includes('upload_artifact=true'));
  assert(steps.some((s) => s.kind === 'windows-fetch-and-purge'));
});

test('planCommands supports Option B (--publish-store) with zero GitHub artifact upload', () => {
  const steps = planCommands({
    targets: ['windows'],
    desktopVersion: '1.0.6',
    publishStore: true,
    watch: true,
  });
  const winDispatch = steps.find((s) => s.target === 'windows' && s.cmd === 'gh');
  assert(winDispatch);
  assert(winDispatch.args.includes('publish_store=true'));
  assert(winDispatch.args.includes('upload_artifact=false'));
  assert(!steps.some((s) => s.kind === 'windows-fetch-and-purge'));
});

test('planCommands inserts release-git step before gh dispatch when --push and bump are set', () => {
  const withPush = planCommands({
    targets: ['android', 'windows'],
    mobileVersion: '1.0.3',
    desktopVersion: '1.0.6',
    bump: 'patch',
    push: true,
  });
  const gitIdx = withPush.findIndex((s) => s.kind === 'release-git');
  const winIdx = withPush.findIndex((s) => s.target === 'windows' && s.cmd === 'gh');
  assert.equal(gitIdx, 0);
  assert(winIdx > gitIdx);

  const withoutPush = planCommands({ targets: ['windows'], desktopVersion: '1.0.6', bump: 'patch', push: false });
  assert(!withoutPush.some((s) => s.kind === 'release-git'));

  const noBump = planCommands({ targets: ['windows'], bump: 'none', push: true });
  assert(!noBump.some((s) => s.kind === 'release-git'));
});

test('planCommands adds Developer ID notarized DMG steps only when --with-dmg is set', () => {
  const masOnly = planCommands({ targets: ['macos'], desktopVersion: '1.0.6' });
  assert.equal(masOnly.length, 2);
  assert(masOnly[0].args.includes('package:mas'));
  assert(masOnly[1].args.includes('tools/verify-macos-release.mjs'));

  const withDmg = planCommands({ targets: ['macos'], desktopVersion: '1.0.6', withDmg: true });
  assert(withDmg.some((s) => s.args.includes('package:release')));
  assert(withDmg.some((s) => s.cmd === 'sh' && s.args[1].includes('notarytool') && s.args[1].includes('Kloda.app')));
  assert(withDmg.some((s) => s.args.includes('package:dmg')));
  assert(withDmg.some((s) => s.cmd === 'sh' && s.args[1].includes('Kloda-1.0.6-macos-arm64.dmg')));
  assert(withDmg.some((s) => s.args.includes('package:mas')));
  assert(withDmg.at(-1).args.includes('tools/verify-macos-release.mjs'));
});
