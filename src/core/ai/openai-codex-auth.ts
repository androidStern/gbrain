import { existsSync, mkdirSync, openSync, closeSync, readFileSync, writeFileSync, renameSync, unlinkSync, statSync, chmodSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { AIConfigError, AITransientError } from './errors.ts';

const DEFAULT_CODEX_BASE_URL = 'https://chatgpt.com/backend-api/codex';
const CODEX_OAUTH_TOKEN_URL = 'https://auth.openai.com/oauth/token';
const CODEX_OAUTH_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const REFRESH_SKEW_SECONDS = 120;
const REFRESH_LOCK_TIMEOUT_MS = 30_000;
const REFRESH_LOCK_STALE_MS = 60_000;

export interface OpenAICodexCredentials {
  accessToken: string;
  baseURL: string;
  headers: Record<string, string>;
  source: 'hermes-auth-store';
}

export type OpenAICodexCredentialResolver = (
  env: Record<string, string | undefined>,
) => Promise<OpenAICodexCredentials>;

interface HermesAuthStore {
  version?: number;
  active_provider?: string;
  updated_at?: string;
  providers?: Record<string, unknown>;
  [key: string]: unknown;
}

interface CodexProviderState {
  auth_mode?: string;
  last_refresh?: string;
  tokens?: Record<string, unknown>;
  [key: string]: unknown;
}

function expandHome(path: string): string {
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return join(homedir(), path.slice(2));
  return path;
}

function getHermesHome(env: Record<string, string | undefined>): string {
  const raw = env.HERMES_HOME?.trim();
  return resolve(expandHome(raw && raw.length > 0 ? raw : join(homedir(), '.hermes')));
}

function getHermesAuthFile(env: Record<string, string | undefined>): string {
  return join(getHermesHome(env), 'auth.json');
}

function getBaseURL(env: Record<string, string | undefined>): string {
  return (
    env.OPENAI_CODEX_BASE_URL?.trim().replace(/\/+$/, '') ||
    env.HERMES_CODEX_BASE_URL?.trim().replace(/\/+$/, '') ||
    DEFAULT_CODEX_BASE_URL
  );
}

function readAuthStore(authFile: string): HermesAuthStore {
  if (!existsSync(authFile)) {
    throw new AIConfigError(
      'OpenAI Codex OAuth credentials were not found in the Hermes auth store.',
      'Run `hermes auth add openai-codex`, then retry the gbrain command.',
    );
  }
  try {
    const parsed = JSON.parse(readFileSync(authFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object') throw new Error('auth store is not an object');
    return parsed as HermesAuthStore;
  } catch (err) {
    throw new AIConfigError(
      `Could not read Hermes Codex OAuth credentials: ${err instanceof Error ? err.message : String(err)}`,
      `Inspect ${authFile}; re-authenticate with \`hermes auth add openai-codex\` if it is corrupt.`,
    );
  }
}

function getCodexState(store: HermesAuthStore): CodexProviderState {
  const providers = store.providers;
  const state = providers && typeof providers === 'object'
    ? (providers['openai-codex'] as CodexProviderState | undefined)
    : undefined;
  if (!state || typeof state !== 'object') {
    throw new AIConfigError(
      'Hermes has no openai-codex OAuth state.',
      'Run `hermes auth add openai-codex`, then retry the gbrain command.',
    );
  }
  if (!state.tokens || typeof state.tokens !== 'object') {
    throw new AIConfigError(
      'Hermes openai-codex OAuth state is missing tokens.',
      'Run `hermes auth add openai-codex`, then retry the gbrain command.',
    );
  }
  return state;
}

function readCodexTokens(authFile: string): Record<string, unknown> {
  const store = readAuthStore(authFile);
  return getCodexState(store).tokens!;
}

export function hasOpenAICodexAuthStore(env: Record<string, string | undefined>): boolean {
  try {
    const tokens = readCodexTokens(getHermesAuthFile(env));
    return (
      typeof tokens.access_token === 'string' &&
      tokens.access_token.trim().length > 0 &&
      typeof tokens.refresh_token === 'string' &&
      tokens.refresh_token.trim().length > 0
    );
  } catch {
    return false;
  }
}

function getRequiredToken(tokens: Record<string, unknown>, key: 'access_token' | 'refresh_token'): string {
  const value = tokens[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new AIConfigError(
      `Hermes openai-codex OAuth state is missing ${key}.`,
      'Run `hermes auth add openai-codex`, then retry the gbrain command.',
    );
  }
  return value.trim();
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length < 2 || !parts[1]) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, '=');
    return JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

function accessTokenIsExpiring(accessToken: string, skewSeconds = REFRESH_SKEW_SECONDS): boolean {
  const payload = decodeJwtPayload(accessToken);
  const exp = payload?.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) return true;
  return Date.now() / 1000 + skewSeconds >= exp;
}

function codexAccountId(accessToken: string, tokens: Record<string, unknown>): string | null {
  const payload = decodeJwtPayload(accessToken);
  const claim = payload?.['https://api.openai.com/auth.chatgpt_account_id'];
  if (typeof claim === 'string' && claim.trim()) return claim.trim();
  const tokenAccount = tokens.account_id;
  if (typeof tokenAccount === 'string' && tokenAccount.trim()) return tokenAccount.trim();
  return null;
}

function buildHeaders(accessToken: string, tokens: Record<string, unknown>): Record<string, string> {
  const headers: Record<string, string> = {
    'User-Agent': 'codex_cli_rs/0.0.0 (GBrain)',
    originator: 'codex_cli_rs',
  };
  const accountId = codexAccountId(accessToken, tokens);
  if (accountId) headers['ChatGPT-Account-ID'] = accountId;
  return headers;
}

async function sleep(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms));
}

async function withRefreshLock<T>(authFile: string, fn: () => Promise<T>): Promise<T> {
  const lockPath = `${authFile}.gbrain-codex.lock`;
  const deadline = Date.now() + REFRESH_LOCK_TIMEOUT_MS;
  while (true) {
    try {
      mkdirSync(dirname(lockPath), { recursive: true });
      const fd = openSync(lockPath, 'wx', 0o600);
      closeSync(fd);
      try {
        writeFileSync(lockPath, JSON.stringify({ pid: process.pid, created_at: new Date().toISOString() }) + '\n', { mode: 0o600 });
        return await fn();
      } finally {
        try { unlinkSync(lockPath); } catch { /* already gone */ }
      }
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        const age = Date.now() - statSync(lockPath).mtimeMs;
        if (age > REFRESH_LOCK_STALE_MS) {
          unlinkSync(lockPath);
          continue;
        }
      } catch {
        // Lock disappeared between exists/stat; retry immediately.
        continue;
      }
      if (Date.now() >= deadline) {
        throw new AITransientError(
          'Timed out waiting for the GBrain Codex OAuth refresh lock.',
        );
      }
      await sleep(75);
    }
  }
}

async function refreshTokens(accessToken: string, refreshToken: string): Promise<Record<string, string>> {
  const response = await fetch(CODEX_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: CODEX_OAUTH_CLIENT_ID,
    }),
  });

  if (!response.ok) {
    let detail = '';
    try {
      const body = await response.json() as any;
      const err = body?.error;
      if (typeof err === 'string') detail = err;
      else if (err && typeof err === 'object') detail = err.message || err.code || err.type || '';
      if (!detail && typeof body?.error_description === 'string') detail = body.error_description;
    } catch { /* ignore body parse failures */ }
    throw new AIConfigError(
      `Codex OAuth token refresh failed with HTTP ${response.status}${detail ? `: ${detail}` : ''}.`,
      'Run `hermes auth add openai-codex` if the refresh token is expired or has been revoked.',
    );
  }

  let body: any;
  try {
    body = await response.json();
  } catch (err) {
    throw new AIConfigError(
      'Codex OAuth token refresh returned invalid JSON.',
      'Run `hermes auth add openai-codex` if this repeats.',
    );
  }

  if (typeof body?.access_token !== 'string' || !body.access_token.trim()) {
    throw new AIConfigError(
      'Codex OAuth token refresh did not return an access_token.',
      'Run `hermes auth add openai-codex` if this repeats.',
    );
  }

  return {
    access_token: body.access_token.trim(),
    refresh_token: typeof body.refresh_token === 'string' && body.refresh_token.trim()
      ? body.refresh_token.trim()
      : refreshToken,
    previous_access_token: accessToken,
  };
}

function saveRefreshedTokens(
  authFile: string,
  store: HermesAuthStore,
  state: CodexProviderState,
  oldTokens: Record<string, unknown>,
  refreshed: Record<string, string>,
): void {
  const providers = store.providers && typeof store.providers === 'object'
    ? store.providers
    : {};
  const nextTokens = {
    ...oldTokens,
    access_token: refreshed.access_token,
    refresh_token: refreshed.refresh_token,
  };
  const nextState: CodexProviderState = {
    ...state,
    tokens: nextTokens,
    last_refresh: new Date().toISOString().replace('+00:00', 'Z'),
    auth_mode: 'chatgpt',
  };
  const nextStore: HermesAuthStore = {
    ...store,
    providers: {
      ...providers,
      'openai-codex': nextState,
    },
    updated_at: new Date().toISOString(),
  };
  const tmp = `${authFile}.tmp.gbrain-${process.pid}-${randomUUID()}`;
  mkdirSync(dirname(authFile), { recursive: true });
  writeFileSync(tmp, JSON.stringify(nextStore, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, authFile);
  try { chmodSync(authFile, 0o600); } catch { /* best effort */ }
}

async function refreshIfNeeded(
  env: Record<string, string | undefined>,
  tokens: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const authFile = getHermesAuthFile(env);
  const accessToken = getRequiredToken(tokens, 'access_token');
  if (!accessTokenIsExpiring(accessToken)) return tokens;

  return withRefreshLock(authFile, async () => {
    const store = readAuthStore(authFile);
    const state = getCodexState(store);
    const latestTokens = state.tokens!;
    const latestAccessToken = getRequiredToken(latestTokens, 'access_token');
    if (!accessTokenIsExpiring(latestAccessToken)) return latestTokens;

    const refreshToken = getRequiredToken(latestTokens, 'refresh_token');
    try {
      const refreshed = await refreshTokens(latestAccessToken, refreshToken);
      saveRefreshedTokens(authFile, store, state, latestTokens, refreshed);
      return {
        ...latestTokens,
        access_token: refreshed.access_token,
        refresh_token: refreshed.refresh_token,
      };
    } catch (err) {
      // Another client can win a refresh race using Hermes's Python flock.
      // Re-read once: if the store now has a fresh access token, use it.
      const racedTokens = readCodexTokens(authFile);
      const racedAccessToken = getRequiredToken(racedTokens, 'access_token');
      if (!accessTokenIsExpiring(racedAccessToken)) return racedTokens;
      throw err;
    }
  });
}

export async function resolveOpenAICodexCredentials(
  env: Record<string, string | undefined>,
): Promise<OpenAICodexCredentials> {
  const authFile = getHermesAuthFile(env);
  const tokens = await refreshIfNeeded(env, readCodexTokens(authFile));
  const accessToken = getRequiredToken(tokens, 'access_token');
  return {
    accessToken,
    baseURL: getBaseURL(env),
    headers: buildHeaders(accessToken, tokens),
    source: 'hermes-auth-store',
  };
}

export async function createOpenAICodexProviderOptions(
  env: Record<string, string | undefined>,
  resolver: OpenAICodexCredentialResolver = resolveOpenAICodexCredentials,
): Promise<{
  name: string;
  baseURL: string;
  apiKey: string;
  headers: Record<string, string>;
}> {
  const credentials = await resolver(env);
  return {
    name: 'openai-codex',
    baseURL: credentials.baseURL,
    apiKey: credentials.accessToken,
    headers: credentials.headers,
  };
}
