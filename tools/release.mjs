#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const ALL_TARGETS = ['android', 'ios', 'macos', 'windows'];
const SHORTCUTS = { all: ALL_TARGETS, mobile: ['android', 'ios'], desktop: ['macos', 'windows'] };
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;
const DOPPLER_PREFIX = ['doppler', 'run', '--project', 'kloda', '--config', 'dev_personal', '--'];

export function parseTargets(raw) {
  if (!raw || typeof raw !== 'string') {
    throw new Error(`Invalid --targets value. Use a comma-separated list of: ${ALL_TARGETS.join(', ')}, mobile, desktop, all`);
  }
  const seen = new Set();
  for (const part of raw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    if (part in SHORTCUTS) for (const t of SHORTCUTS[part]) seen.add(t);
    else if (ALL_TARGETS.includes(part)) seen.add(part);
    else throw new Error(`Unknown release target "${part}". Allowed: ${ALL_TARGETS.join(', ')}, mobile, desktop, all`);
  }
  if (seen.size === 0) throw new Error('No release targets selected.');
  return ALL_TARGETS.filter((t) => seen.has(t));
}

export function bumpSemver(version, kind) {
  const m = SEMVER_RE.exec(String(version).trim());
  if (!m) throw new Error(`Invalid semver "${version}" (expected X.Y.Z).`);
  let [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (kind === 'none') return `${maj}.${min}.${pat}`;
  if (kind === 'patch') pat += 1;
  else if (kind === 'minor') { min += 1; pat = 0; }
  else if (kind === 'major') { maj += 1; min = 0; pat = 0; }
  else throw new Error(`Invalid bump kind "${kind}". Expected none, patch, minor, or major.`);
  return `${maj}.${min}.${pat}`;
}

function replaceOnce(content, pattern, replacer, label) {
  if (!pattern.test(content)) throw new Error(`Could not find ${label} to update.`);
  return content.replace(pattern, replacer);
}

function replaceAllRequired(content, pattern, replacer, label) {
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  if (!re.test(content)) throw new Error(`Could not find ${label} to update.`);
  return content.replace(re, replacer);
}

export function applyVersionUpdates(files, { targets, bump = 'none', mobileVersion, desktopVersion }) {
  const updated = { ...files };
  const summary = {};
  if (targets.includes('android') || targets.includes('ios')) {
    const appJson = JSON.parse(files.appJson);
    const oldMobile = appJson.expo.version;
    const nextMobile = mobileVersion ? bumpSemver(mobileVersion, 'none') : bumpSemver(oldMobile, bump);
    const mobilePkg = JSON.parse(files.mobilePkg);
    appJson.expo.version = nextMobile;
    mobilePkg.version = nextMobile;
    updated.appJson = `${JSON.stringify(appJson, null, 2)}\n`;
    updated.mobilePkg = `${JSON.stringify(mobilePkg, null, 2)}\n`;

    const codeMatch = files.androidGradle.match(/versionCode\s+(\d+)/);
    if (!codeMatch) throw new Error('Could not find versionCode in Android build.gradle.');
    const oldCode = Number(codeMatch[1]);
    updated.androidGradle = replaceOnce(
      replaceOnce(files.androidGradle, /(versionCode\s+)\d+/, `$1${oldCode + 1}`, 'Android versionCode'),
      /(versionName\s+")[^"]+(")/, `$1${nextMobile}$2`, 'Android versionName',
    );
    const buildMatch = files.iosPlist.match(/(<key>CFBundleVersion<\/key>\s*<string>)(\d+)(<\/string>)/);
    if (!buildMatch) throw new Error('Could not find CFBundleVersion in Info.plist.');
    const oldBuild = Number(buildMatch[2]);
    updated.iosPlist = replaceOnce(
      replaceOnce(files.iosPlist, /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]+(<\/string>)/, `$1${nextMobile}$2`, 'iOS CFBundleShortVersionString'),
      /(<key>CFBundleVersion<\/key>\s*<string>)\d+(<\/string>)/, `$1${oldBuild + 1}$2`, 'iOS CFBundleVersion',
    );
    updated.iosPbxproj = replaceAllRequired(
      replaceAllRequired(files.iosPbxproj, /(MARKETING_VERSION\s*=\s*)[^;]+(;)/, `$1${nextMobile}$2`, 'iOS MARKETING_VERSION'),
      /(CURRENT_PROJECT_VERSION\s*=\s*)\d+(;)/, `$1${oldBuild + 1}$2`, 'iOS CURRENT_PROJECT_VERSION',
    );
    summary.mobile = { from: oldMobile, to: nextMobile, androidCode: `${oldCode} -> ${oldCode + 1}`, iosBuild: `${oldBuild} -> ${oldBuild + 1}` };
  }
  if (targets.includes('macos') || targets.includes('windows')) {
    const desktopPkg = JSON.parse(files.desktopPkg);
    const oldDesktop = desktopPkg.version;
    const nextDesktop = desktopVersion ? bumpSemver(desktopVersion, 'none') : bumpSemver(oldDesktop, bump);
    desktopPkg.version = nextDesktop;
    updated.desktopPkg = `${JSON.stringify(desktopPkg, null, 2)}\n`;
    if (files.installerIss) {
      updated.installerIss = replaceOnce(files.installerIss, /(#define\s+MyAppVersion\s+")[^"]+(")/, `$1${nextDesktop}$2`, 'MyAppVersion in kloda-installer.iss');
    }
    summary.desktop = { from: oldDesktop, to: nextDesktop, msix: `${nextDesktop}.0` };
  }
  return { updated, summary };
}

export function planCommands({
  targets, desktopVersion, mobileVersion, bump = 'none', push = false, withApk = false, withDmg = false,
  skipNative = false, watch = false, publishStore = false, noWait = false, archivePath = '/tmp/Kloda-iOS.xcarchive',
}) {
  const steps = [];
  const hasBump = bump !== 'none' || Boolean(mobileVersion) || Boolean(desktopVersion);
  if (push && hasBump) {
    const tags = [mobileVersion ? `mobile-${mobileVersion}` : null, desktopVersion ? `desktop-${desktopVersion}` : null].filter(Boolean).join(', ');
    steps.push({ target: 'release-git', kind: 'release-git', label: `Commit & push ONLY bumped version files (${tags || bump})` });
  }
  if (targets.includes('android') || targets.includes('ios')) {
    steps.push({ target: 'mobile-common', cmd: DOPPLER_PREFIX[0], args: [...DOPPLER_PREFIX.slice(1), 'node', 'tools/render-doppler-configs.mjs'] });
  }
  if (targets.includes('android')) {
    if (!skipNative) steps.push({ target: 'android', cmd: DOPPLER_PREFIX[0], args: [...DOPPLER_PREFIX.slice(1), 'node', 'tools/build-native-android.mjs'] });
    steps.push({ target: 'android', cmd: './gradlew', args: [':native:testDebugUnitTest'], cwd: 'apps/mobile/android' });
    steps.push({ target: 'android', cmd: 'python3', args: ['tools/check-android-elf-alignment.py'] });
    steps.push({ target: 'android', cmd: DOPPLER_PREFIX[0], args: [...DOPPLER_PREFIX.slice(1), './gradlew', 'bundleRelease', '-PklodaRequireReleaseSigning=true'], cwd: 'apps/mobile/android' });
    if (withApk) {
      steps.push({ target: 'android', cmd: DOPPLER_PREFIX[0], args: [...DOPPLER_PREFIX.slice(1), './gradlew', 'assembleRelease', '-PklodaRequireReleaseSigning=true'], cwd: 'apps/mobile/android' });
      steps.push({ target: 'android', cmd: 'python3', args: ['tools/check-android-apk.py', 'apps/mobile/android/app/build/outputs/apk/release/app-release.apk'] });
    }
  }
  if (targets.includes('ios')) {
    if (!skipNative) steps.push({ target: 'ios', cmd: DOPPLER_PREFIX[0], args: [...DOPPLER_PREFIX.slice(1), 'node', 'tools/build-native-ios.mjs'] });
    steps.push({ target: 'ios', cmd: 'node', args: ['tools/verify-ios-release.mjs'] });
    steps.push({
      target: 'ios', cmd: DOPPLER_PREFIX[0],
      args: [...DOPPLER_PREFIX.slice(1), 'xcodebuild', '-workspace', 'apps/mobile/ios/KlodaSecurePhotosSync.xcworkspace', '-scheme', 'KlodaSecurePhotosSync', '-configuration', 'Release', '-destination', 'generic/platform=iOS', '-archivePath', archivePath, 'archive'],
    });
    steps.push({ target: 'ios', cmd: 'node', args: ['tools/verify-ios-release.mjs', '--app', `${archivePath}/Products/Applications/KlodaSecurePhotosSync.app`] });
  }
  if (targets.includes('macos')) {
    if (withDmg) {
      const dmgPath = `apps/desktop/dist/release/macos/Kloda-${desktopVersion ?? '1.0.0'}-macos-arm64.dmg`;
      steps.push({ target: 'macos', cmd: DOPPLER_PREFIX[0], args: [...DOPPLER_PREFIX.slice(1), 'npm', 'run', 'package:release', '--workspace', '@kloda/desktop', '--', '--skip-dmg'] });
      steps.push({ target: 'macos', cmd: 'sh', args: ['-c', 'rm -f /tmp/Kloda-app-notary.zip && ditto -c -k --keepParent apps/desktop/dist/release/macos/Kloda.app /tmp/Kloda-app-notary.zip && xcrun notarytool submit /tmp/Kloda-app-notary.zip --keychain-profile "${KLODA_NOTARY_PROFILE:-kloda-notary}" --wait && xcrun stapler staple apps/desktop/dist/release/macos/Kloda.app && rm -f /tmp/Kloda-app-notary.zip'] });
      steps.push({ target: 'macos', cmd: 'npm', args: ['run', 'package:dmg', '--workspace', '@kloda/desktop'] });
      steps.push({ target: 'macos', cmd: 'sh', args: ['-c', `xcrun notarytool submit "${dmgPath}" --keychain-profile "\${KLODA_NOTARY_PROFILE:-kloda-notary}" --wait && xcrun stapler staple "${dmgPath}"`] });
    }
    steps.push({ target: 'macos', cmd: DOPPLER_PREFIX[0], args: [...DOPPLER_PREFIX.slice(1), 'npm', 'run', 'package:mas', '--workspace', '@kloda/desktop'] });
    steps.push({ target: 'macos', cmd: 'node', args: ['tools/verify-macos-release.mjs'] });
  }
  if (targets.includes('windows')) {
    const msixVer = `${desktopVersion ?? '1.0.0'}.0`;
    steps.push({
      target: 'windows', cmd: 'gh',
      args: ['workflow', 'run', 'release-windows.yml', '-f', `version_msix=${msixVer}`, '-f', 'display_name=Kloda', '-f', 'run_msix_smoke=true', '-f', `publish_store=${publishStore}`, '-f', 'commit_submission=false', '-f', `upload_artifact=${!publishStore}`],
    });
    if (!publishStore && !noWait) {
      steps.push({ target: 'windows', kind: 'windows-fetch-and-purge', label: 'Wait for release-windows.yml, download MSIX to dist/releases/<stamp>/, and DELETE GitHub artifact immediately' });
    } else if (publishStore && watch) {
      steps.push({ target: 'windows', cmd: 'sh', args: ['-c', 'sleep 3 && gh run watch "$(gh run list --workflow release-windows.yml --limit 1 --json databaseId --jq .[0].databaseId)"'] });
    }
  }
  return steps;
}

function parseArgs(argv) {
  const opts = { bump: 'none', push: false, withApk: false, withDmg: false, skipNative: false, watch: false, publishStore: false, noWait: false, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--targets') opts.targetsRaw = argv[++i];
    else if (arg === '--bump') opts.bump = argv[++i];
    else if (arg === '--mobile-version') opts.mobileVersion = argv[++i];
    else if (arg === '--desktop-version') opts.desktopVersion = argv[++i];
    else if (arg === '--push') opts.push = true;
    else if (arg === '--with-apk') opts.withApk = true;
    else if (arg === '--with-dmg') opts.withDmg = true;
    else if (arg === '--skip-native') opts.skipNative = true;
    else if (arg === '--watch') opts.watch = true;
    else if (arg === '--publish-store') opts.publishStore = true;
    else if (arg === '--no-wait') opts.noWait = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else throw new Error(`Unknown flag: ${arg}`);
  }
  return opts;
}

function loadLocalReleaseEnv(root) {
  const localPath = join(root, '.local-dev/release.local.json');
  const merged = { ...process.env };
  if (existsSync(localPath)) {
    const localCfg = JSON.parse(readFileSync(localPath, 'utf8'));
    for (const [k, v] of Object.entries(localCfg)) if (!merged[k] && typeof v === 'string') merged[k] = v;
  }
  return merged;
}

function assertSimPairOff(root) {
  const script = join(root, '.local-dev/sim-pair.sh');
  if (!existsSync(script)) return;
  const res = spawnSync(script, ['status'], { cwd: root, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`sim-pair status check failed:\n${res.stderr || res.stdout}`);
  if (/^ON\s*:/m.test(res.stdout)) throw new Error(`sim-pair patch is active! Run '.local-dev/sim-pair.sh off' before releasing.\n${res.stdout}`);
}

function assertWindowsVersionSynced(root) {
  const diff = spawnSync('git', ['diff', '--quiet', '--', 'apps/desktop/package.json'], { cwd: root });
  if (diff.status !== 0) throw new Error('apps/desktop/package.json has uncommitted changes. GitHub Actions builds from origin — commit & push first, or re-run with --push.');
  const ahead = spawnSync('git', ['rev-list', '--count', '@{u}..HEAD'], { cwd: root, encoding: 'utf8' });
  if (ahead.status === 0 && Number(ahead.stdout.trim()) > 0) {
    throw new Error(`Local branch is ${ahead.stdout.trim()} commit(s) ahead of upstream. Push first (or re-run with --push) so Windows CI builds the right version.`);
  }
}

function commitAndPushVersionFiles(root, summary) {
  const candidates = ['apps/mobile/app.json', 'apps/mobile/package.json', 'apps/desktop/package.json', 'apps/desktop/build/kloda-installer.iss'];
  const changed = candidates.filter((rel) => existsSync(join(root, rel)) && spawnSync('git', ['diff', '--quiet', '--', rel], { cwd: root }).status !== 0);
  if (changed.length === 0) return;
  const parts = [summary.mobile ? `mobile ${summary.mobile.to}` : null, summary.desktop ? `desktop ${summary.desktop.to}` : null].filter(Boolean);
  for (const args of [['add', '--', ...changed], ['commit', '-m', `chore(release): bump ${parts.join(', ')}`], ['push']]) {
    const res = spawnSync('git', args, { cwd: root, stdio: 'inherit' });
    if (res.status !== 0) throw new Error(`git ${args[0]} failed with code ${res.status}`);
  }
}

function waitForNewWindowsRun(root, dispatchedAtMs, env) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const res = spawnSync('gh', ['run', 'list', '--workflow', 'release-windows.yml', '--limit', '5', '--json', 'databaseId,createdAt'], { cwd: root, env, encoding: 'utf8' });
    if (res.status === 0 && res.stdout.trim()) {
      const match = JSON.parse(res.stdout).find((r) => Date.parse(r.createdAt) >= dispatchedAtMs - 5000);
      if (match) return String(match.databaseId);
    }
    spawnSync('sleep', ['2']);
  }
  throw new Error('Timed out waiting for newly dispatched release-windows.yml run ID.');
}

function fetchAndPurgeWindowsArtifact(root, runId, outDir, env) {
  mkdirSync(outDir, { recursive: true });
  if (spawnSync('gh', ['run', 'watch', runId, '--exit-status'], { cwd: root, env, stdio: 'inherit' }).status !== 0) throw new Error(`release-windows.yml run ${runId} failed.`);
  if (spawnSync('gh', ['run', 'download', runId, '-n', 'windows-store-msix', '-D', outDir], { cwd: root, env, stdio: 'inherit' }).status !== 0) throw new Error(`Failed to download windows-store-msix from run ${runId}.`);
  const listRes = spawnSync('gh', ['api', `repos/{owner}/{repo}/actions/runs/${runId}/artifacts`, '--jq', '.artifacts[] | select(.name=="windows-store-msix") | .id'], { cwd: root, env, encoding: 'utf8' });
  if (listRes.status !== 0) throw new Error(`Failed to list artifacts for run ${runId}: ${listRes.stderr}`);
  for (const id of listRes.stdout.split(/\s+/).filter(Boolean)) {
    if (spawnSync('gh', ['api', '-X', 'DELETE', `repos/{owner}/{repo}/actions/artifacts/${id}`], { cwd: root, env, stdio: 'inherit' }).status !== 0) throw new Error(`Downloaded MSIX, but failed to delete GitHub artifact ${id}!`);
    console.log(`  Purged GitHub artifact ${id} (run ${runId}).`);
  }
}

async function promptIfNeeded(opts) {
  if (opts.targetsRaw || !process.stdin.isTTY) return opts;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const t = (await rl.question('Targets (android,ios,macos,windows | mobile | desktop | all): ')).trim();
    const b = (await rl.question('Version bump (none | patch | minor | major) [none]: ')).trim() || 'none';
    return { ...opts, targetsRaw: t, bump: b };
  } finally { rl.close(); }
}

async function main() {
  const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
  const rawOpts = await promptIfNeeded(parseArgs(process.argv.slice(2)));
  if (rawOpts.help || !rawOpts.targetsRaw) {
    console.log('Usage: npm run release -- --targets <android,ios,macos,windows|mobile|desktop|all> [--bump none|patch|minor|major] [--mobile-version X.Y.Z] [--desktop-version X.Y.Z] [--push] [--with-apk] [--with-dmg] [--skip-native] [--publish-store] [--watch] [--no-wait] [--dry-run]');
    process.exit(rawOpts.help ? 0 : 1);
  }
  const targets = parseTargets(rawOpts.targetsRaw);
  const paths = {
    appJson: join(root, 'apps/mobile/app.json'), mobilePkg: join(root, 'apps/mobile/package.json'),
    androidGradle: join(root, 'apps/mobile/android/app/build.gradle'),
    iosPlist: join(root, 'apps/mobile/ios/KlodaSecurePhotosSync/Info.plist'),
    iosPbxproj: join(root, 'apps/mobile/ios/KlodaSecurePhotosSync.xcodeproj/project.pbxproj'),
    desktopPkg: join(root, 'apps/desktop/package.json'), installerIss: join(root, 'apps/desktop/build/kloda-installer.iss'),
  };
  const files = {};
  for (const [k, p] of Object.entries(paths)) if (existsSync(p)) files[k] = readFileSync(p, 'utf8');
  const { updated, summary } = applyVersionUpdates(files, { targets, bump: rawOpts.bump, mobileVersion: rawOpts.mobileVersion, desktopVersion: rawOpts.desktopVersion });
  const archivePath = '/tmp/Kloda-iOS.xcarchive';
  const steps = planCommands({
    targets, desktopVersion: summary.desktop?.to, mobileVersion: summary.mobile?.to, bump: rawOpts.bump, push: rawOpts.push,
    withApk: rawOpts.withApk, withDmg: rawOpts.withDmg, skipNative: rawOpts.skipNative, watch: rawOpts.watch, publishStore: rawOpts.publishStore, noWait: rawOpts.noWait, archivePath,
  });

  console.log(`\nKloda Release Plan — targets: ${targets.join(', ')}${rawOpts.dryRun ? ' (DRY RUN)' : ''}`);
  if (summary.mobile) console.log(`  Mobile : ${summary.mobile.from} -> ${summary.mobile.to} (Android code ${summary.mobile.androidCode}, iOS build ${summary.mobile.iosBuild})`);
  if (summary.desktop) console.log(`  Desktop: ${summary.desktop.from} -> ${summary.desktop.to} (MSIX ${summary.desktop.msix})`);
  console.log('Steps:');
  for (const [idx, s] of steps.entries()) console.log(`  ${idx + 1}. [${s.target}] ${s.kind ? s.label : `${s.cwd ? `(cd ${s.cwd}) ` : ''}${s.cmd} ${s.args.join(' ')}`}`);
  if (rawOpts.dryRun) return;

  assertSimPairOff(root);
  const env = loadLocalReleaseEnv(root);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = join(root, 'dist/releases', stamp);
  mkdirSync(outDir, { recursive: true });
  for (const [k, content] of Object.entries(updated)) if (content !== files[k]) writeFileSync(paths[k], content, 'utf8');

  let dispatchedAtMs = 0;
  for (const s of steps) {
    if (s.kind === 'release-git') { commitAndPushVersionFiles(root, summary); continue; }
    if (s.kind === 'windows-fetch-and-purge') { fetchAndPurgeWindowsArtifact(root, waitForNewWindowsRun(root, dispatchedAtMs, env), outDir, env); continue; }
    if (s.target === 'windows' && s.cmd === 'gh' && s.args[0] === 'workflow') {
      if (!rawOpts.push) assertWindowsVersionSynced(root);
      dispatchedAtMs = Date.now();
    }
    console.log(`\n>>> [${s.target}] ${s.cmd} ${s.args.join(' ')}`);
    const res = spawnSync(s.cmd, s.args, { cwd: s.cwd ? join(root, s.cwd) : root, env, stdio: 'inherit' });
    if (res.status !== 0) throw new Error(`Step failed (${s.target}): ${s.cmd} exited with code ${res.status}`);
  }

  const copyIfExists = (src, name) => { if (existsSync(src)) { copyFileSync(src, join(outDir, name)); console.log(`  Collected: ${join(outDir, name)}`); } };
  console.log('\nRelease Artifacts:');
  if (targets.includes('android')) {
    copyIfExists(join(root, 'apps/mobile/android/app/build/outputs/bundle/release/app-release.aab'), `Kloda-${summary.mobile.to}-android.aab`);
    if (rawOpts.withApk) copyIfExists(join(root, 'apps/mobile/android/app/build/outputs/apk/release/app-release.apk'), `Kloda-${summary.mobile.to}-android.apk`);
  }
  if (targets.includes('ios')) console.log(`  iOS archive: ${archivePath} (distribute via Xcode Organizer / Transporter)`);
  if (targets.includes('macos')) {
    copyIfExists(join(root, `apps/desktop/dist/release/mas/Kloda-${summary.desktop.to}-mas-arm64.pkg`), `Kloda-${summary.desktop.to}-mas-arm64.pkg`);
    if (rawOpts.withDmg) copyIfExists(join(root, `apps/desktop/dist/release/macos/Kloda-${summary.desktop.to}-macos-arm64.dmg`), `Kloda-${summary.desktop.to}-macos-arm64.dmg`);
  }
  if (targets.includes('windows')) console.log(`  Windows MSIX: ${rawOpts.publishStore ? `dispatched (${summary.desktop.msix}) -> direct Partner Center Draft` : `downloaded to ${outDir} (GitHub artifact purged)`}`);
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().catch((err) => { console.error(`\n[release] ERROR: ${err.message}`); process.exit(1); });
}
