import fs from 'node:fs';
import path from 'node:path';
import type { CredentialProtector } from './dpapi.js';
import type { StoredCredential } from './types.js';

export function credentialPath(dataDir: string): string {
  return path.join(dataDir, 'credential.dpapi');
}

export async function loadCredential(
  dataDir: string,
  protector: CredentialProtector,
): Promise<StoredCredential | null> {
  const file = credentialPath(dataDir);
  let blob: string;
  try {
    blob = fs.readFileSync(file, 'utf8').trim();
  } catch {
    return null;
  }
  if (!blob) return null;
  const plain = await protector.unprotect(blob);
  const parsed = JSON.parse(plain) as Partial<StoredCredential>;
  if (
    typeof parsed.credential !== 'string' ||
    typeof parsed.agentId !== 'string' ||
    typeof parsed.branchId !== 'string'
  ) {
    throw new Error('Stored agent credential is malformed.');
  }
  return {
    credential: parsed.credential,
    agentId: parsed.agentId,
    branchId: parsed.branchId,
    agentName: typeof parsed.agentName === 'string' ? parsed.agentName : 'Agent',
  };
}

export async function saveCredential(
  dataDir: string,
  credential: StoredCredential,
  protector: CredentialProtector,
): Promise<void> {
  fs.mkdirSync(dataDir, { recursive: true });
  const blob = await protector.protect(JSON.stringify(credential));
  const file = credentialPath(dataDir);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, blob, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function deleteCredential(dataDir: string): void {
  try {
    fs.rmSync(credentialPath(dataDir), { force: true });
  } catch {
    // ignore
  }
}
