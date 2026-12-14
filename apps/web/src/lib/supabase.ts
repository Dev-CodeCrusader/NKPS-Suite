import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

export const supabase: SupabaseClient | null =
  supabaseUrl && supabaseAnonKey
    ? createClient(supabaseUrl, supabaseAnonKey, {
        auth: {
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      })
    : null;

export function requireSupabase(): SupabaseClient {
  if (!supabase) {
    throw new Error('Supabase environment variables are not configured.');
  }
  return supabase;
}

export function coreDb() {
  return requireSupabase().schema('core');
}

export function getFileWorkerUrl(): string {
  const url = (import.meta.env.VITE_FILE_WORKER_URL as string | undefined)?.trim();
  if (!url) {
    throw new Error('File worker URL (VITE_FILE_WORKER_URL) is not configured.');
  }
  return url.replace(/\/+$/, '');
}
