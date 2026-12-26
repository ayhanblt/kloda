import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const components = new Map();

function addComponent({ type = 'library', name, version, purl, scope }) {
  if (!name || !version) return;
  const key = `${purl ?? `${type}:${name}@${version}`}`;
  if (components.has(key)) return;
  components.set(key, {
    type,
    name,
    version,
    ...(purl ? { purl } : {}),
    ...(scope ? { scope } : {}),
  });
}

function parseNpmLock(relPath) {
  const full = join(root, relPath);
  if (!existsSync(full)) return;
  const lock = JSON.parse(readFileSync(full, 'utf8'));
  const packages = lock.packages ?? {};
  for (const [pkgPath, meta] of Object.entries(packages)) {
    if (!pkgPath || !meta || typeof meta !== 'object') continue;
    if (!pkgPath.includes('node_modules/')) continue;
    const parts = pkgPath.split('node_modules/');
    const name = parts[parts.length - 1];
    if (!name || !meta.version) continue;
    const scope = meta.dev ? 'optional' : 'required';
    addComponent({
      name,
      version: meta.version,
      purl: `pkg:npm/${name.startsWith('@') ? name.replace('/', '%2F') : name}@${meta.version}`,
      scope,
    });
  }
}

function parseCargoLock(relPath) {
  const full = join(root, relPath);
  if (!existsSync(full)) return;
  const text = readFileSync(full, 'utf8');
  const blocks = text.split(/\n\[\[package\]\]\n/);
  for (const block of blocks.slice(1)) {
    const name = block.match(/^name\s*=\s*"([^"]+)"/m)?.[1];
    const version = block.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
    if (!name || !version) continue;
    addComponent({
      name,
      version,
      purl: `pkg:cargo/${name}@${version}`,
      scope: 'required',
    });
  }
}

parseNpmLock('package-lock.json');
parseCargoLock('Cargo.lock');
const packagesDir = join(root, 'packages');
if (existsSync(packagesDir)) {
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      parseCargoLock(join('packages', entry.name, 'Cargo.lock'));
    }
  }
}

const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const bom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  version: 1,
  metadata: {
    timestamp: new Date().toISOString(),
    component: {
      type: 'application',
      name: rootPkg.name ?? 'kloda',
      version: rootPkg.version ?? '1.0.0',
      licenses: [{ license: { id: 'AGPL-3.0-only' } }],
    },
  },
  components: [...components.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version)),
};

const outPath = join(root, 'SBOM.cdx.json');
writeFileSync(outPath, `${JSON.stringify(bom, null, 2)}\n`);
console.log(`Generated SBOM.cdx.json with ${bom.components.length} components.`);
