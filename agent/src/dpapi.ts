import { spawn } from 'node:child_process';

export interface CredentialProtector {
  protect(plainText: string): Promise<string>;
  unprotect(encryptedBase64: string): Promise<string>;
}

const ENCRYPT_SCRIPT = [
  'Add-Type -AssemblyName System.Security',
  '$in = [Console]::In.ReadToEnd().Trim()',
  'if ([string]::IsNullOrWhiteSpace($in)) { throw "No input" }',
  '$bytes = [Convert]::FromBase64String($in)',
  '$out = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::LocalMachine)',
  '[Console]::Out.Write([Convert]::ToBase64String($out))',
].join('; ');

const DECRYPT_SCRIPT = [
  'Add-Type -AssemblyName System.Security',
  '$in = [Console]::In.ReadToEnd().Trim()',
  'if ([string]::IsNullOrWhiteSpace($in)) { throw "No input" }',
  '$bytes = [Convert]::FromBase64String($in)',
  '$out = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::LocalMachine)',
  '[Console]::Out.Write([Convert]::ToBase64String($out))',
].join('; ');

function runPowerShell(script: string, stdin: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
    );
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Windows DPAPI operation timed out.'));
    }, 20_000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Windows DPAPI is unavailable: ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`Windows DPAPI failed (exit ${code}): ${stderr.trim() || 'unknown error'}`));
        return;
      }
      resolve(stdout.trim());
    });
    child.stdin.end(stdin, 'utf8');
  });
}

/**
 * Windows DPAPI protector (LocalMachine scope so the service and CLI under
 * different accounts can read the credential on the same branch computer).
 */
export function createWindowsDpapiProtector(): CredentialProtector {
  return {
    async protect(plainText: string): Promise<string> {
      if (process.platform !== 'win32') {
        throw new Error('Windows DPAPI credential protection is only available on Windows.');
      }
      const b64 = Buffer.from(plainText, 'utf8').toString('base64');
      return runPowerShell(ENCRYPT_SCRIPT, b64);
    },
    async unprotect(encryptedBase64: string): Promise<string> {
      if (process.platform !== 'win32') {
        throw new Error('Windows DPAPI credential protection is only available on Windows.');
      }
      const b64 = await runPowerShell(DECRYPT_SCRIPT, encryptedBase64);
      return Buffer.from(b64, 'base64').toString('utf8');
    },
  };
}
