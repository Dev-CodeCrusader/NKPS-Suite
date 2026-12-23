/**
 * Generates an Ed25519 release signing key pair.
 * Usage: node scripts/generate-release-key.mjs [outDir]
 * Writes release-private.pem and release-public.pem. Keep the private key in
 * GitHub Secrets (AGENT_RELEASE_SIGNING_KEY) and put the public key in each
 * agent's config.json as releasePublicKey (or NKPS_AGENT_RELEASE_PUBLIC_KEY).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const outDir = path.resolve(process.argv[2] || '.');
fs.mkdirSync(outDir, { recursive: true });
const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
fs.writeFileSync(path.join(outDir, 'release-private.pem'), privatePem, { mode: 0o600 });
fs.writeFileSync(path.join(outDir, 'release-public.pem'), publicPem);
console.log(`Wrote ${path.join(outDir, 'release-private.pem')}`);
console.log(`Wrote ${path.join(outDir, 'release-public.pem')}`);
