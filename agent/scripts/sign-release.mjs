/**
 * Builds a signed agent release:
 *   dist/release/nkps-agent-<version>.cjs
 *   dist/release/latest.json
 *   dist/release/latest.json.sig
 *
 * Usage: node scripts/sign-release.mjs
 * Env: AGENT_RELEASE_SIGNING_KEY (PKCS8 PEM Ed25519 private key, or base64 of it)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const bundle = path.join(root, 'dist', 'index.cjs');
if (!fs.existsSync(bundle)) {
  throw new Error('dist/index.cjs is missing. Run pnpm --filter @nkps/agent build first.');
}

let keyText = (process.env.AGENT_RELEASE_SIGNING_KEY || '').trim();
if (!keyText) {
  throw new Error('AGENT_RELEASE_SIGNING_KEY is required (Ed25519 PKCS8 private key PEM or base64).');
}
if (!keyText.includes('BEGIN')) keyText = Buffer.from(keyText, 'base64').toString('utf8');
keyText = keyText.replace(/\\n/g, '\n');
const privateKey = crypto.createPrivateKey(keyText);
if (privateKey.asymmetricKeyType !== 'ed25519') {
  throw new Error('AGENT_RELEASE_SIGNING_KEY must be an Ed25519 key.');
}

const version = pkg.version;
const releaseDir = path.join(root, 'dist', 'release');
fs.rmSync(releaseDir, { recursive: true, force: true });
fs.mkdirSync(releaseDir, { recursive: true });

const fileName = `nkps-agent-${version}.cjs`;
const bytes = fs.readFileSync(bundle);
const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
const manifest = {
  version,
  file: fileName,
  sha256,
  sizeBytes: bytes.length,
  publishedAt: new Date().toISOString(),
};
const manifestText = JSON.stringify(manifest, null, 2);
const signature = crypto.sign(null, Buffer.from(manifestText, 'utf8'), privateKey);

fs.writeFileSync(path.join(releaseDir, fileName), bytes);
fs.writeFileSync(path.join(releaseDir, 'latest.json'), manifestText);
fs.writeFileSync(path.join(releaseDir, 'latest.json.sig'), signature.toString('base64'));
console.log(`Signed ${fileName} (${bytes.length} bytes, sha256 ${sha256})`);
