export const AGENT_VERSION = '0.2.0';

export interface AgentToolsConfig {
  sumatraPdfPath?: string;
  libreofficePath?: string;
}

export interface AgentConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  workerUrl: string;
  /** Ed25519 public key (SPKI PEM) used to verify signed release manifests. */
  releasePublicKey?: string;
  /** Optional one-time pairing code written by the installer; cleared after registration. */
  pairingCode?: string;
  dataDir?: string;
  heartbeatSeconds?: number;
  pollSeconds?: number;
  updateCheckSeconds?: number;
  realtimeEnabled?: boolean;
  tools?: AgentToolsConfig;
}

export interface AgentJob {
  id: string;
  branch_id: string;
  agent_id: string | null;
  type: string;
  payload: Record<string, unknown>;
  status: 'queued' | 'claimed' | 'running' | 'done' | 'failed' | 'cancelled';
  attempts: number;
  max_attempts: number;
  timeout_seconds: number;
  result: Record<string, unknown> | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface StoredCredential {
  credential: string;
  agentId: string;
  branchId: string;
  agentName: string;
}

export interface RegisterInfo {
  hostname: string;
  version: string;
  platform: string;
  capabilities?: string[];
  freeDiskBytes?: number | null;
}

export interface RegisterResponse {
  agentId: string;
  branchId: string;
  agentName: string;
  credential: string;
  issuedAt: string;
}

export interface TokenResponse {
  token: string;
  expiresIn: number;
  expiresAt: string;
  agentId: string;
  branchId: string;
  agentName: string;
  authEpoch: number;
}

export interface WindowsPrinterInfo {
  name: string;
  driverName: string | null;
  portName: string | null;
  printerStatus: string | null;
  isDefault: boolean;
}

export interface ToolPaths {
  sumatraPdf: string | null;
  libreoffice: string | null;
}

export interface ReleaseManifest {
  version: string;
  file: string;
  sha256: string;
  sizeBytes: number;
  notes?: string;
  publishedAt?: string;
}
