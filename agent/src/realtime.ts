import WebSocket, { type RawData } from 'ws';
import type { AgentAuth } from './auth.js';
import type { Logger } from './logger.js';
import type { AgentConfig } from './types.js';

/**
 * Best-effort Realtime subscription used only as a nudge to poll immediately.
 * Polling every 30 seconds remains the source of truth and works if Realtime is
 * blocked by a proxy or rejects the custom agent role.
 */
export class RealtimeNudge {
  private socket: WebSocket | null = null;
  private stopped = false;
  private attempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private ref = 0;

  constructor(
    private readonly config: AgentConfig,
    private readonly auth: AgentAuth,
    private readonly logger: Logger,
    private readonly onNudge: () => void,
  ) {}

  start(): void {
    if (this.stopped || this.config.realtimeEnabled === false) return;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.reconnectTimer = null;
    this.heartbeatTimer = null;
    this.refreshTimer = null;
    try {
      this.socket?.close();
    } catch {
      // ignore
    }
    this.socket = null;
  }

  private nextRef(): string {
    this.ref += 1;
    return String(this.ref);
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    let token: string;
    try {
      token = await this.auth.getToken();
    } catch {
      this.scheduleReconnect();
      return;
    }
    if (this.stopped) return;

    const base = this.config.supabaseUrl.replace(/^http/i, 'ws');
    const url = `${base}/realtime/v1/websocket?apikey=${encodeURIComponent(
      this.config.supabaseAnonKey,
    )}&vsn=1.0.0`;

    let socket: WebSocket;
    try {
      socket = new WebSocket(url, {
        headers: {
          apikey: this.config.supabaseAnonKey,
          Authorization: `Bearer ${token}`,
        },
        handshakeTimeout: 15_000,
      });
    } catch (err) {
      this.logger.debug('Realtime connection could not start; using polling.', {
        error: err instanceof Error ? err.message : String(err),
      });
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.on('open', () => {
      this.logger.debug('Realtime socket connected; joining agent job channel.');
      socket.send(
        JSON.stringify({
          topic: 'realtime:core:agent_jobs',
          event: 'phx_join',
          payload: {
            config: {
              broadcast: { ack: false, self: false },
              presence: { key: '' },
              postgres_changes: [{ event: '*', schema: 'core', table: 'agent_jobs' }],
            },
            access_token: token,
          },
          ref: this.nextRef(),
          join_ref: '1',
        }),
      );
      this.heartbeatTimer = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(
            JSON.stringify({
              topic: 'phoenix',
              event: 'heartbeat',
              payload: {},
              ref: this.nextRef(),
            }),
          );
        }
      }, 25_000);
      this.heartbeatTimer.unref?.();
      // Reconnect before the 15-minute agent token expires.
      this.refreshTimer = setTimeout(() => {
        try {
          socket.close();
        } catch {
          // ignore
        }
      }, 10 * 60_000);
      this.refreshTimer.unref?.();
    });

    socket.on('message', (data: RawData) => {
      const text = typeof data === 'string' ? data : data.toString('utf8');
      try {
        const msg = JSON.parse(text) as {
          event?: string;
          payload?: { status?: string; data?: { type?: string; table?: string } };
        };
        if (msg.event === 'phx_reply' && msg.payload?.status === 'ok') {
          this.attempts = 0;
          this.onNudge();
          return;
        }
        if (msg.event === 'postgres_changes' || msg.payload?.data?.table === 'agent_jobs') {
          this.onNudge();
        }
      } catch {
        // Ignore non-JSON frames.
      }
    });

    const handleClosed = (reason: string): void => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
      if (this.refreshTimer) clearTimeout(this.refreshTimer);
      this.heartbeatTimer = null;
      this.refreshTimer = null;
      if (!this.stopped) {
        this.logger.debug('Realtime socket closed; polling continues.', { reason });
        this.scheduleReconnect();
      }
    };

    socket.on('error', (err: Error) => {
      this.logger.debug('Realtime socket error; polling continues.', { error: err.message });
    });
    socket.on('close', (code: number) => handleClosed(`code ${code}`));
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    const delay = Math.min(60_000, 1000 * 2 ** Math.min(this.attempts, 6));
    this.attempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
    this.reconnectTimer.unref();
  }
}
