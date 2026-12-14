#!/usr/bin/env node
/**
 * Uploads `apps/web/dist` straight to Hostinger over FTP/FTPS.
 *
 * This mirrors what `.github/workflows/deploy-web.yml` does with lftp, for
 * machines that do not have lftp installed. It only ever uploads and creates
 * directories; it never deletes remote files.
 *
 * Required env vars (all optional to skip, but the script needs all five):
 *   HOSTINGER_FTP_HOST      e.g. ftp.nkps.in or the server IP
 *   HOSTINGER_FTP_USER      e.g. u738929575
 *   HOSTINGER_FTP_PASSWORD
 *   HOSTINGER_REMOTE_DIR    e.g. /home/u738929575/domains/suite.nkps.in/public_html
 * Optional:
 *   HOSTINGER_FTP_PORT      default 21
 *   HOSTINGER_FTP_PROTOCOL  `ftp` (default) or `ftps` (explicit TLS on port 21)
 *
 * Usage: pnpm deploy:ftp
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const LOCAL_DIST = path.resolve('apps/web/dist');

function requireEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function walk(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full));
  }
  return out;
}

function curl(args) {
  const res = spawnSync('curl.exe', args, { encoding: 'utf8' });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`curl exited ${res.status}: ${(res.stderr || res.stdout || '').trim()}`);
  }
  return res.stdout;
}

function main() {
  if (!existsSync(LOCAL_DIST)) {
    throw new Error(`Build output not found at ${LOCAL_DIST}. Run "pnpm build" first.`);
  }

  const host = requireEnv('HOSTINGER_FTP_HOST');
  const user = requireEnv('HOSTINGER_FTP_USER');
  const password = requireEnv('HOSTINGER_FTP_PASSWORD');
  const remoteDir = requireEnv('HOSTINGER_REMOTE_DIR').replace(/\/+$/, '');
  const port = process.env.HOSTINGER_FTP_PORT?.trim() || '21';
  const protocol = (process.env.HOSTINGER_FTP_PROTOCOL?.trim() || 'ftp').toLowerCase();
  if (protocol === 'sftp') {
    throw new Error(
      'This script supports FTP/FTPS only (curl has no SFTP support). ' +
        'For SFTP use the GitHub Actions workflow, which mirrors the build with lftp.',
    );
  }
  const sslArgs = protocol === 'ftps' ? ['--ssl-reqd'] : [];

  const files = walk(LOCAL_DIST);
  const total = files.length;
  console.log(`Uploading ${total} files to ${protocol}://${host}:${port}${remoteDir}`);

  let uploaded = 0;
  for (const rel of files) {
    const local = path.join(LOCAL_DIST, rel);
    const remote = `${remoteDir}/${rel.split(path.sep).join('/')}`;
    const url = `${protocol}://${host}:${port}${encodeURI(remote)}`;

    try {
      curl([
        '--silent',
        '--show-error',
        '--fail',
        '--ftp-create-dirs',
        '--retry',
        '3',
        '--max-time',
        '60',
        ...sslArgs,
        '--user',
        `${user}:${password}`,
        '--upload-file',
        local,
        url,
      ]);
      uploaded += 1;
      if (uploaded % 20 === 0 || uploaded === total) {
        console.log(`  ${uploaded}/${total} uploaded`);
      }
    } catch (err) {
      const size = statSync(local).size;
      throw new Error(`Failed to upload ${rel} (${size} bytes): ${err.message}`);
    }
  }

  console.log(`Done. ${uploaded}/${total} files uploaded.`);
  console.log('Verify: open https://suite.nkps.in and hard-refresh (Ctrl+F5).');
}

try {
  main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}
