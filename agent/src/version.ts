declare const __AGENT_VERSION__: string | undefined;

/** Replaced at bundle time by esbuild from package.json; falls back in dev/tests. */
export const AGENT_VERSION =
  typeof __AGENT_VERSION__ !== 'undefined' && __AGENT_VERSION__ ? __AGENT_VERSION__ : '0.2.0';
