import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface LoggerOptions {
  dir: string;
  fileName?: string;
  maxBytes?: number;
  maxFiles?: number;
  minLevel?: LogLevel;
  echoToConsole?: boolean;
}

/**
 * Structured JSON-lines logger with size-based rotation.
 * Writes synchronously: low volume (heartbeat + jobs) and safe on process exit.
 */
export class Logger {
  private readonly filePath: string;
  private readonly maxBytes: number;
  private readonly maxFiles: number;
  private readonly minLevel: LogLevel;
  private readonly echoToConsole: boolean;
  private dirReady = false;

  constructor(options: LoggerOptions, private readonly baseFields: Record<string, unknown> = {}) {
    this.filePath = path.join(options.dir, options.fileName ?? 'agent.log');
    this.maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
    this.maxFiles = options.maxFiles ?? 5;
    this.minLevel = options.minLevel ?? (process.env.NKPS_AGENT_LOG_LEVEL as LogLevel) ?? 'info';
    this.echoToConsole = options.echoToConsole ?? process.env.NKPS_AGENT_STDIO === '1';
  }

  child(fields: Record<string, unknown>): Logger {
    const child = new Logger(
      {
        dir: path.dirname(this.filePath),
        fileName: path.basename(this.filePath),
        maxBytes: this.maxBytes,
        maxFiles: this.maxFiles,
        minLevel: this.minLevel,
        echoToConsole: this.echoToConsole,
      },
      { ...this.baseFields, ...fields },
    );
    child.dirReady = this.dirReady;
    return child;
  }

  debug(msg: string, fields?: Record<string, unknown>): void {
    this.write('debug', msg, fields);
  }
  info(msg: string, fields?: Record<string, unknown>): void {
    this.write('info', msg, fields);
  }
  warn(msg: string, fields?: Record<string, unknown>): void {
    this.write('warn', msg, fields);
  }
  error(msg: string, fields?: Record<string, unknown>): void {
    this.write('error', msg, fields);
  }

  private write(level: LogLevel, msg: string, fields?: Record<string, unknown>): void {
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[this.minLevel]) return;
    const line = `${JSON.stringify({
      ts: new Date().toISOString(),
      level,
      msg,
      ...this.baseFields,
      ...(fields ?? {}),
    })}\n`;
    if (this.echoToConsole) {
      const out = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
      out.write(line);
    }
    try {
      if (!this.dirReady) {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        this.dirReady = true;
      }
      this.rotateIfNeeded(Buffer.byteLength(line));
      fs.appendFileSync(this.filePath, line, 'utf8');
    } catch {
      // Logging must never crash the agent.
    }
  }

  private rotateIfNeeded(incomingBytes: number): void {
    let size = 0;
    try {
      size = fs.statSync(this.filePath).size;
    } catch {
      return;
    }
    if (size + incomingBytes <= this.maxBytes) return;

    try {
      fs.rmSync(`${this.filePath}.${this.maxFiles}`, { force: true });
    } catch {
      // ignore
    }
    for (let i = this.maxFiles - 1; i >= 1; i -= 1) {
      const from = `${this.filePath}.${i}`;
      const to = `${this.filePath}.${i + 1}`;
      if (fs.existsSync(from)) {
        try {
          fs.renameSync(from, to);
        } catch {
          // ignore
        }
      }
    }
    try {
      fs.renameSync(this.filePath, `${this.filePath}.1`);
    } catch {
      // ignore
    }
  }
}
