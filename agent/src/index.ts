import fs from 'node:fs';
import path from 'node:path';
import { ApiClient } from './api.js';
import { AgentAuth } from './auth.js';
import { defaultConfigPath, loadConfig } from './config.js';
import { createDefaultRegistry } from './handlers.js';
import { Logger } from './logger.js';
import { AgentRuntime } from './runner.js';
import { AGENT_VERSION } from './version.js';

function argumentValue(args: string[], flag: string): string | null {
  const index = args.indexOf(flag);
  if (index >= 0 && args[index + 1]) return args[index + 1]!;
  const prefix = `${flag}=`;
  const found = args.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : null;
}

function runManualRollback(): boolean {
  const args = process.argv.slice(2);
  if (!args.includes('--rollback')) return false;
  const target = path.resolve(
    process.env.NKPS_AGENT_UPDATE_TARGET?.trim() || process.argv[1] || 'index.cjs',
  );
  const backup = `${target}.prev`;
  if (!fs.existsSync(backup)) {
    console.error(`No previous agent version found at ${backup}.`);
    process.exitCode = 1;
    return true;
  }
  fs.copyFileSync(backup, target);
  console.log(`Restored the previous agent version into ${target}. Restart the NKPS Local Agent service.`);
  return true;
}

async function main(): Promise<void> {
  if (runManualRollback()) return;

  const args = process.argv.slice(2);
  if (args.includes('--version')) {
    console.log(AGENT_VERSION);
    return;
  }

  const configPath = argumentValue(args, '--config') || defaultConfigPath();
  const config = loadConfig(configPath);
  const dataDir = config.dataDir ?? path.dirname(path.resolve(configPath));
  const logger = new Logger({ dir: path.join(dataDir, 'logs'), fileName: 'agent.log' });

  logger.info('Initializing NKPS Local Agent.', {
    version: AGENT_VERSION,
    configPath,
    dataDir,
    node: process.version,
  });

  const auth = new AgentAuth(config, configPath, logger);
  const api = new ApiClient(config, auth);
  const registry = createDefaultRegistry();
  const runtime = new AgentRuntime(config, auth, api, logger, registry, AGENT_VERSION);

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Shutdown signal received.', { signal });
    runtime
      .stop()
      .then(() => process.exit(0))
      .catch((err) => {
        logger.error('Error while stopping agent.', {
          error: err instanceof Error ? err.message : String(err),
        });
        process.exit(1);
      });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled promise rejection.', {
      error: reason instanceof Error ? reason.message : String(reason),
    });
  });
  process.on('uncaughtException', (err) => {
    logger.error('Uncaught exception; exiting for the service manager to restart.', {
      error: err.message,
      stack: err.stack,
    });
    process.exit(1);
  });

  runtime.start();
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
