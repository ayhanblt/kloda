import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dbId = process.env.CLOUDFLARE_D1_DATABASE_ID?.trim();
if (!dbId) {
  console.error('Missing CLOUDFLARE_D1_DATABASE_ID. Run via: doppler run -- node tools/render-doppler-configs.mjs');
  process.exit(1);
}

const examplePath = join(root, 'services/remote-signaling/wrangler.toml.example');
const outPath = join(root, 'services/remote-signaling/wrangler.toml');
const rendered = readFileSync(examplePath, 'utf8').replaceAll('<CLOUDFLARE_D1_DATABASE_ID>', dbId);
writeFileSync(outPath, rendered);
console.log('Rendered services/remote-signaling/wrangler.toml from Doppler.');
