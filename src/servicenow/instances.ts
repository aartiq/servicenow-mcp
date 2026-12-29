/**
 * Multi-instance manager for NowAIKit.
 *
 * Supports connecting to multiple ServiceNow instances (e.g. dev, staging, prod,
 * or multiple customers) from a single MCP session.
 *
 * Configuration methods (in priority order):
 *   1. SN_INSTANCES_CONFIG: path to an instances.json file
 *   2. SN_INSTANCE_<NAME>_URL / SN_INSTANCE_<NAME>_AUTH env var groups
 *   3. Single-instance legacy env vars (SERVICENOW_INSTANCE_URL, etc.) → registered as "default"
 *
 * Usage:
 *   import { instanceManager } from './instances.js';
 *   const client = instanceManager.getClient();          // current instance
 *   const client = instanceManager.getClient('prod');    // specific instance
 *   instanceManager.switch('prod');                      // switch active instance
 */
import { readFileSync, existsSync, writeFileSync, chmodSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

// ─── Local per-user OAuth token store (written by `nowaikit auth login`) ─────────────────────────
// Read/write here directly (rather than importing the CLI layer) to avoid a servicenow→cli import.
function tokenStorePath(): string { return join(homedir(), '.config', 'nowaikit', 'tokens.json'); }
function storeKey(url: string): string { return url.replace(/https?:\/\//, '').replace(/[^a-z0-9]/gi, '_'); }
interface StoredToken { accessToken: string; refreshToken: string; expiresAt: number; snUser?: string; snUserSysId?: string }
function readStoredToken(url: string): StoredToken | undefined {
  try {
    const store = JSON.parse(readFileSync(tokenStorePath(), 'utf8')) as { tokens?: Record<string, StoredToken> };
    return store.tokens?.[storeKey(url)];
  } catch { return undefined; }
}
function writeStoredToken(url: string, t: { accessToken: string; refreshToken: string; expiresAt: number }): void {
  try {
    const p = tokenStorePath();
    const store = (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : { tokens: {} }) as { tokens: Record<string, StoredToken> };
    const prev = store.tokens[storeKey(url)] || {} as StoredToken;
    store.tokens[storeKey(url)] = { ...prev, accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt };
    writeFileSync(p, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
    try { chmodSync(p, 0o600); } catch { /* Windows: ignore */ }
  } catch { /* best-effort persistence */ }
}
/** The connection for a browser sign-in saved on this computer. It renews its own token. */
function storedSignIn(url: string, clientId?: string, clientSecret?: string): ServiceNowConfig | undefined {
  const stored = clientId ? readStoredToken(url) : undefined;
  if (!stored?.accessToken || !stored.refreshToken) return undefined;
  return {
    instanceUrl: url,
    authMethod: 'oauth',
    authMode: 'per-user',
    perUserBearerToken: stored.accessToken,
    perUserRefreshToken: stored.refreshToken,
    perUserTokenExpiry: stored.expiresAt,
    oauth: { clientId, clientSecret },
    onTokenRefreshed: (t) => writeStoredToken(url, t),
  };
}
import { ServiceNowClient } from './client.js';
import type { ServiceNowConfig } from './types.js';
import type { InstanceFlags } from '../utils/call-context.js';

interface InstanceEntry {
  name: string;
  url: string;
  group: string;
  environment: string;
  client: ServiceNowClient;
  /** This instance's own permission flags, when its config states any. */
  flags?: InstanceFlags;
}

/** What the tool gate needs to know about the instance a call targets. */
export interface InstanceInfo {
  name: string;
  url: string;
  host: string;
  environment: string;
  flags?: InstanceFlags;
}

const FLAG_KEYS: Array<[keyof InstanceFlags, string, string]> = [
  ['write', 'writeEnabled', 'write_enabled'],
  ['scripting', 'scriptingEnabled', 'scripting_enabled'],
  ['cmdbWrite', 'cmdbWriteEnabled', 'cmdb_write_enabled'],
  ['atf', 'atfEnabled', 'atf_enabled'],
  ['nowAssist', 'nowAssistEnabled', 'now_assist_enabled'],
];

/** Per-instance permission flags from a config object (camelCase or snake_case keys). */
export function flagsFromConfig(cfg: Record<string, unknown> | undefined): InstanceFlags | undefined {
  if (!cfg) return undefined;
  const flags: InstanceFlags = {};
  for (const [key, camel, snake] of FLAG_KEYS) {
    const v = cfg[camel] ?? cfg[snake];
    if (v === undefined || v === null) continue;
    flags[key] = v === true || v === 'true';
  }
  return Object.keys(flags).length ? flags : undefined;
}

function hostOf(url: string): string {
  try { return new URL(url).host.toLowerCase(); } catch { return String(url || '').toLowerCase(); }
}

/**
 * Instance URLs must be https: Basic credentials and OAuth tokens go out on every request. Plain
 * http is accepted only with NOWAIKIT_ALLOW_INSECURE_HTTP=true (local mock servers).
 */
export function assertSecureInstanceUrl(url: string, name = 'default'): void {
  let parsed: URL;
  try { parsed = new URL(url); } catch {
    throw new Error(`Instance "${name}" has an invalid URL: "${url}". Use the full https URL, e.g. https://acme.service-now.com.`);
  }
  if (parsed.protocol === 'https:') return;
  if (process.env.NOWAIKIT_ALLOW_INSECURE_HTTP === 'true') return;
  throw new Error(
    `Instance "${name}" uses ${parsed.protocol}// (${parsed.host}). NowAIKit only connects over https, because credentials are sent with every request. ` +
      'Change the instance URL to https://, or set NOWAIKIT_ALLOW_INSECURE_HTTP=true if you really mean to send credentials over plain http (local test servers only).',
  );
}

export class InstanceManager {
  private instances: Map<string, InstanceEntry> = new Map();
  private currentName: string = 'default';
  /** Set when SN_INSTANCES_CONFIG names a file that exists but cannot be used. Every lookup then fails with it. */
  private configError?: string;

  constructor() {
    this.load();
  }

  /** Load every source. A configuration that must not be used (an http:// instance URL) is reported on every call instead of crashing the import. */
  private load(): void {
    try {
      this.loadInstances();
    } catch (err) {
      this.configError = err instanceof Error ? err.message : String(err);
      process.stderr.write(`[nowaikit] ${this.configError}\n`);
    }
  }

  /**
   * Decide the starting instance. SN_DEFAULT_INSTANCE always wins over a config file's own default,
   * whichever source loaded the instances (SN_INSTANCES_CONFIG, the wizard store, or env groups).
   * Matched case-insensitively, since env names are lower-cased but file names keep their case.
   * Returns the registered instance name, or undefined if neither choice matches.
   */
  private pickDefault(fileDefault?: string): string | undefined {
    const find = (want: string) => {
      const w = want.toLowerCase();
      for (const name of this.instances.keys()) if (name.toLowerCase() === w) return name;
      return undefined;
    };
    const fromEnv = (process.env.SN_DEFAULT_INSTANCE || '').trim();
    if (fromEnv) {
      const hit = find(fromEnv);
      if (hit) return hit;
      process.stderr.write(
        `[nowaikit] SN_DEFAULT_INSTANCE="${fromEnv}" does not match any configured instance ` +
          `(${[...this.instances.keys()].join(', ') || 'none'}). Falling back to the config default.\n`
      );
    }
    return fileDefault ? find(fileDefault) : undefined;
  }

  private loadInstances(): void {
    // 1. Try instances.json config file
    const configPath = process.env.SN_INSTANCES_CONFIG;
    if (configPath && !existsSync(configPath)) {
      // Say so: silently using another source means queries can land on an instance nobody chose.
      process.stderr.write(`[nowaikit] SN_INSTANCES_CONFIG points at "${configPath}", which does not exist. Falling back to the other configured sources.\n`);
    }
    if (configPath && existsSync(configPath)) {
      // A file that is there but unusable must stop the server from quietly connecting somewhere
      // else (the wizard store's default instance). Nothing is loaded and every call says why.
      let raw: any;
      try {
        raw = JSON.parse(readFileSync(configPath, 'utf8'));
        if (!raw || typeof raw !== 'object' || !raw.instances || typeof raw.instances !== 'object') {
          throw new Error('it has no "instances" object');
        }
      } catch (err) {
        this.configError =
          `SN_INSTANCES_CONFIG points at "${configPath}", but it could not be used: ${err instanceof Error ? err.message : String(err)}. ` +
          'Fix the file, or unset SN_INSTANCES_CONFIG to use the instances saved by `nowaikit setup`.';
        process.stderr.write(`[nowaikit] ${this.configError}\n`);
        return;
      }
      // The file may be the store `nowaikit setup` writes (camelCase keys, stored OAuth sessions). The
      // web dashboard points SN_INSTANCES_CONFIG at exactly that file. Load it the way that store is
      // always loaded, so nothing depends on which variable named it.
      const entries = Object.values(raw.instances) as Array<Record<string, unknown>>;
      if (raw.defaultInstance !== undefined || entries.some((e) => e && e['instanceUrl'] !== undefined && e['instance_url'] === undefined && e['url'] === undefined)) {
        this.loadWizardStore(raw);
        return;
      }
      const defaultName: string = raw.default_instance || raw.default || 'default';
      for (const [name, cfg] of Object.entries(raw.instances)) {
        const c = cfg as any;
        try {
          this.register(name, this.buildConfig(
            c.instance_url || c.url,
            c.auth_method || c.auth || 'basic',
            c
          ), c.group || 'Default', c.environment || '', flagsFromConfig(c));
        } catch (err) {
          process.stderr.write(`[nowaikit] Skipping instance "${name}": ${err instanceof Error ? err.message : String(err)}\n`);
        }
      }
      const chosen = this.pickDefault(defaultName);
      if (chosen) this.currentName = chosen;
      return;
    }

    // 2. Try the wizard config store (~/.config/nowaikit/instances.json)
    //    Written by `nowaikit setup` - allows the HTTP server and MCP server
    //    to work without a .env file after running the setup wizard.
    const wizardConfigPath = join(homedir(), '.config', 'nowaikit', 'instances.json');
    if (existsSync(wizardConfigPath)) {
      try {
        const raw = JSON.parse(readFileSync(wizardConfigPath, 'utf8'));
        // A store with no instances left (all removed) is the same as no store: use the environment.
        if (Object.keys(raw?.instances ?? {}).length > 0) {
          this.loadWizardStore(raw);
          return;
        }
      } catch (err) {
        // Keep going with the environment, but say that the saved instances were not used.
        process.stderr.write(`[nowaikit] Could not read ${wizardConfigPath} (${err instanceof Error ? err.message : String(err)}). Using environment variables only.\n`);
      }
    }

    // 3. Try SN_INSTANCE_<NAME>_URL env var groups (manual multi-instance env config)
    const envNames = Object.keys(process.env)
      .filter(k => /^SN_INSTANCE_[A-Z0-9_]+_URL$/.test(k))
      .map(k => k.replace(/^SN_INSTANCE_/, '').replace(/_URL$/, '').toLowerCase());

    for (const name of envNames) {
      const upper = name.toUpperCase();
      const url = process.env[`SN_INSTANCE_${upper}_URL`];
      const auth = (process.env[`SN_INSTANCE_${upper}_AUTH`] || 'basic') as 'oauth' | 'basic';
      if (!url) continue;
      const envFlags: Record<string, unknown> = {};
      for (const [, camel, snake] of FLAG_KEYS) {
        const v = process.env[`SN_INSTANCE_${upper}_${snake.toUpperCase()}`];
        if (v !== undefined) envFlags[camel] = v === 'true';
      }
      this.register(name, {
        instanceUrl: url,
        authMethod: auth,
        basic: {
          username: process.env[`SN_INSTANCE_${upper}_USERNAME`],
          password: process.env[`SN_INSTANCE_${upper}_PASSWORD`],
        },
        oauth: {
          clientId: process.env[`SN_INSTANCE_${upper}_CLIENT_ID`],
          clientSecret: process.env[`SN_INSTANCE_${upper}_CLIENT_SECRET`],
          username: process.env[`SN_INSTANCE_${upper}_USERNAME`],
          password: process.env[`SN_INSTANCE_${upper}_PASSWORD`],
        },
      }, 'Default', '', flagsFromConfig(envFlags));
    }

    if (envNames.length) {
      const chosen = this.pickDefault();
      if (chosen) this.currentName = chosen;
    }

    // 4. Legacy single-instance env vars → register as "default" if no others loaded
    //    Supports both SERVICENOW_OAUTH_* (documented in .env.example) and the
    //    older unprefixed SERVICENOW_CLIENT_ID / SERVICENOW_USERNAME forms.
    const legacyUrl = process.env.SERVICENOW_INSTANCE_URL;
    if (legacyUrl && !this.instances.has('default')) {
      // Delegated auth: a pre-obtained access token (e.g. supplied by a host that
      // already manages the OAuth session). Per-user mode sends it as `Bearer
      // <token>` and skips all service-account token acquisition: so a caller with
      // only an access token (no username/password, no client_credentials that this
      // server could exchange) can still connect over stdio.
      const bearer = process.env.SERVICENOW_BEARER_TOKEN || process.env.SN_BEARER_TOKEN;
      if (bearer) {
        this.register('default', {
          instanceUrl: legacyUrl,
          authMethod: 'oauth', // unused in per-user mode; the bearer token is authoritative
          authMode: 'per-user',
          perUserBearerToken: bearer,
          maxRetries: parseInt(process.env.MAX_RETRIES || '3', 10),
          retryDelayMs: parseInt(process.env.RETRY_DELAY_MS || '1000', 10),
          requestTimeoutMs: parseInt(process.env.REQUEST_TIMEOUT_MS || '30000', 10),
        });
        if (this.instances.size === 1) this.currentName = 'default';
        return;
      }
      const auth = (process.env.SERVICENOW_AUTH_METHOD || 'basic') as 'oauth' | 'basic';
      const clientId = process.env.SERVICENOW_OAUTH_CLIENT_ID || process.env.SERVICENOW_CLIENT_ID;
      const clientSecret = process.env.SERVICENOW_OAUTH_CLIENT_SECRET || process.env.SERVICENOW_CLIENT_SECRET;
      // Settings with neither a secret nor a password can only mean a browser sign-in on this computer.
      const hasPassword = process.env.SERVICENOW_OAUTH_PASSWORD || process.env.SERVICENOW_PASSWORD;
      const signedIn = auth === 'oauth' && !clientSecret && !hasPassword ? storedSignIn(legacyUrl, clientId) : undefined;
      this.register('default', signedIn ?? {
        instanceUrl: legacyUrl,
        authMethod: auth,
        basic: {
          // SERVICENOW_USERNAME / _PASSWORD (and the SN_USERNAME alias) also work for basic auth.
          username: process.env.SERVICENOW_BASIC_USERNAME || process.env.SERVICENOW_USERNAME,
          password: process.env.SERVICENOW_BASIC_PASSWORD || process.env.SERVICENOW_PASSWORD,
        },
        oauth: {
          clientId: process.env.SERVICENOW_OAUTH_CLIENT_ID || process.env.SERVICENOW_CLIENT_ID,
          clientSecret: process.env.SERVICENOW_OAUTH_CLIENT_SECRET || process.env.SERVICENOW_CLIENT_SECRET,
          username: process.env.SERVICENOW_OAUTH_USERNAME || process.env.SERVICENOW_USERNAME,
          password: process.env.SERVICENOW_OAUTH_PASSWORD || process.env.SERVICENOW_PASSWORD,
        },
        maxRetries: parseInt(process.env.MAX_RETRIES || '3', 10),
        retryDelayMs: parseInt(process.env.RETRY_DELAY_MS || '1000', 10),
        requestTimeoutMs: parseInt(process.env.REQUEST_TIMEOUT_MS || '30000', 10),
      });
      if (this.instances.size === 1) this.currentName = 'default';
    }
  }

  /** Load the store written by `nowaikit setup` (camelCase keys, optional stored OAuth session per instance). */
  private loadWizardStore(raw: any): void {
    const defaultName: string = raw.defaultInstance || 'default';
    for (const [name, cfg] of Object.entries(raw.instances || {})) {
      const c = cfg as Record<string, unknown>;
      const url = c['instanceUrl'] as string;
      const authMethod = (c['authMethod'] as 'basic' | 'oauth') || 'basic';
      const group = (c['group'] as string) || 'Default';
      const environment = (c['environment'] as string) || '';
      const flags = flagsFromConfig(c);
      try { assertSecureInstanceUrl(url, name); } catch (err) {
        process.stderr.write(`[nowaikit] Skipping instance "${name}": ${err instanceof Error ? err.message : String(err)}\n`);
        continue;
      }

      // Local per-user OAuth: if the user ran `nowaikit auth login`, use their own stored token
      // and let the client refresh it (self-heals the 30-min token, no launcher needed). This
      // path is entirely separate from the multi-tenant gateway (which injects tokens via the
      // SERVICENOW_BEARER_TOKEN env branch and never reads this config file), and from basic/ROPC.
      const signedIn = authMethod === 'oauth' ? storedSignIn(url, c['clientId'] as string | undefined, c['clientSecret'] as string | undefined) : undefined;
      if (signedIn) {
        this.register(name, signedIn, group, environment, flags);
        continue;
      }

      this.register(name, {
        instanceUrl: url,
        authMethod,
        basic: {
          username: c['username'] as string | undefined,
          password: c['password'] as string | undefined,
        },
        oauth: {
          clientId: c['clientId'] as string | undefined,
          clientSecret: c['clientSecret'] as string | undefined,
          username: c['username'] as string | undefined,
          password: c['password'] as string | undefined,
        },
      }, group, environment, flags);
    }
    const chosen = this.pickDefault(defaultName);
    if (chosen) this.currentName = chosen;

    // Permission flags are NOT copied into process.env any more. Each instance keeps its own
    // flags and the tool gate resolves them for the instance a call really targets (the
    // `instance` argument or the one switch_instance selected), so a read-only instance stays
    // read-only whichever instance the server started on. See utils/permissions.ts.
  }

  private buildConfig(url: string, auth: 'oauth' | 'basic', c: any): ServiceNowConfig {
    return {
      instanceUrl: url,
      authMethod: auth,
      basic: { username: c.username, password: c.password },
      oauth: {
        clientId: c.client_id,
        clientSecret: c.client_secret,
        username: c.username,
        password: c.password,
      },
      maxRetries: c.max_retries ?? parseInt(process.env.MAX_RETRIES || '3', 10),
      retryDelayMs: c.retry_delay_ms || parseInt(process.env.RETRY_DELAY_MS || '1000', 10),
      requestTimeoutMs: c.request_timeout_ms || parseInt(process.env.REQUEST_TIMEOUT_MS || '30000', 10),
    };
  }

  private register(name: string, config: ServiceNowConfig, group = 'Default', environment = '', flags?: InstanceFlags): void {
    assertSecureInstanceUrl(config.instanceUrl, name);
    const client = new ServiceNowClient(config);
    client.instanceName = name;
    this.instances.set(name, {
      name,
      url: config.instanceUrl,
      group,
      environment,
      client,
      flags,
    });
  }

  /**
   * The registered name for `want`, matched exactly first and then case-insensitively. Names keep
   * the case they were saved with ("UAT"), so a lookup must not depend on how the caller typed it.
   */
  resolveName(want: string): string | undefined {
    if (this.instances.has(want)) return want;
    const w = want.toLowerCase();
    for (const name of this.instances.keys()) if (name.toLowerCase() === w) return name;
    return undefined;
  }

  /** Return client for named instance (or current instance if no name given). */
  getClient(name?: string): ServiceNowClient {
    if (this.configError) throw new Error(this.configError);
    if (this.instances.size === 0) {
      throw new Error('No ServiceNow instance is configured. Run `nowaikit setup`, or set SERVICENOW_INSTANCE_URL (and credentials) or SN_INSTANCES_CONFIG, then restart your MCP client.');
    }
    const target = name ? this.resolveName(name) : this.currentName;
    const entry = target ? this.instances.get(target) : undefined;
    if (!entry) {
      throw new Error(`Unknown instance "${name ?? this.currentName}". Available: ${this.listNames().join(', ')}`);
    }
    return entry.client;
  }

  /** Name, URL and own permission flags of a registered instance (current one when no name is given). */
  info(name?: string): InstanceInfo | undefined {
    const target = name ? this.resolveName(name) : this.currentName;
    const e = target ? this.instances.get(target) : undefined;
    return e ? { name: e.name, url: e.url, host: hostOf(e.url), environment: e.environment, flags: e.flags } : undefined;
  }

  /** Reload instances from config files (call after config is updated). */
  reload(): void {
    this.instances.clear();
    this.currentName = 'default';
    this.configError = undefined;
    this.load();
  }

  /** Switch the active instance for the session. */
  switch(name: string): void {
    const target = this.resolveName(name);
    if (!target) {
      throw new Error(`Unknown instance "${name}". Available: ${this.listNames().join(', ')}`);
    }
    this.currentName = target;
  }

  getCurrentName(): string {
    return this.currentName;
  }

  getCurrentUrl(): string {
    return this.instances.get(this.currentName)?.url || '';
  }

  listNames(): string[] {
    return Array.from(this.instances.keys());
  }

  listAll(): Array<{ name: string; url: string; active: boolean; group: string; environment: string }> {
    return Array.from(this.instances.values()).map(e => ({
      name: e.name,
      url: e.url,
      active: e.name === this.currentName,
      group: e.group,
      environment: e.environment,
    }));
  }
}

export const instanceManager = new InstanceManager();
