import { fetchOnInstance } from './instance-fetch.js';
import type {
  AuthMode,
  ServiceNowConfig,
  QueryRecordsParams,
  QueryRecordsResponse,
  OAuthTokenResponse,
  ServiceNowApiResponse,
  ServiceNowRecord,
} from './types.js';
import { ServiceNowError } from '../utils/errors.js';
import { withoutSecrets } from '../utils/secrets.js';
import { logger } from '../utils/logging.js';
import { missingRequiredFields } from './mandatory-fields.js';
import { BATCH_MAX_REQUESTS, buildBatchPayload, orderResults, parseBatchResponse, type BatchResult } from './batch.js';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { readLocalUploadFile } from '../utils/local-files.js';
import { gateOutgoing } from '../utils/write-gate.js';
import { enforceUpdateSet } from '../utils/update-set-guard.js';
import { JOURNAL_FIELDS, unsavedValuesWarning } from './write-check.js';
import { refuseIgnoredFields } from './query-check.js';
import { getToolCall, withInternalWrites } from '../utils/call-context.js';
import { requireScripting } from '../utils/permissions.js';
import { TABLE_NAME_PATTERN } from '../utils/table-tiers.js';
import { qv } from '../utils/query.js';
import { assertPublicHttpsUrl, safeFetch } from '../utils/safe-fetch.js';

/**
 * Actionable checklist appended to a 401 on Basic auth. A raw "User is not
 * authenticated" sends people down a multi-hour rabbit hole; these are the real
 * causes, in likelihood order, distilled from field debugging + ServiceNow's own
 * Basic Auth guidance.
 */
export function basicAuthDiagnostic(): string {
  return [
    'Basic auth was rejected by the instance (HTTP 401). Common causes, in order:',
    '  1. Username must be the login user_name, not the email or display name.',
    '  2. The account needs a valid LOCAL password. A populated "Federated ID" on the sys_user record',
    '     means the account is SSO/federated: browser login works but Basic REST does not (no local',
    '     password), even with the right roles. Use a dedicated local integration user, or use OAuth.',
    '  3. ServiceNow\'s "Basic Auth Restriction" may be blocking Basic auth (property',
    '     glide.authenticate.basic_auth.restriction.default_decision = deny). The account then needs the',
    '     snc_basic_auth_api_access role, or must be a Web Service Access Only (WSAO) account.',
    '  4. A corporate proxy may be stripping the Authorization header (the request then arrives as',
    '     "guest"). Test the same call from a different network / phone hotspot.',
    '  5. Confirm the account is active, not locked out, and not flagged password-reset-required.',
    '  6. On Windows, test with curl.exe: PowerShell\'s "curl" is Invoke-WebRequest and will not send -u.',
    '  7. If the instance uses SSO or restricts Basic auth, switch this connection to OAuth (recommended):',
    '     nowaikit setup -> OAuth, then nowaikit auth login.',
    '  Docs: https://www.servicenow.com/community/itsm-articles/review-basic-authentication-account-security/ta-p/3555125',
  ].join('\n');
}

/**
 * Actionable checklist appended to a 403. The request authenticated but was not
 * authorized: for OAuth this is almost always a missing scope/role on the token.
 */
export function forbiddenDiagnostic(authMethod: 'basic' | 'oauth'): string {
  const lines = [
    'Authenticated, but not authorized (HTTP 403). If ServiceNow returned a specific reason above',
    '(e.g. a "Data Policy Exception" or an ACL detail), that IS the actual cause: read it first.',
    'Otherwise, common causes are:',
    '  1. A data policy or field-level ACL is rejecting a field in the request (e.g. a conditionally',
    '     mandatory or read-only field). This can fail some requests and succeed on others depending on',
    '     the exact fields sent, even for the same user.',
    '  2. The account is missing a role this needs (e.g. itil for ITSM, admin for config tables).',
  ];
  if (authMethod === 'oauth') {
    lines.push(
      '  3. Your OAuth app/token is missing API scope. In the OAuth application registry, grant the',
      '     required scope (e.g. "useraccount"), and make sure the token\'s user actually holds the roles.',
      '  4. "Enforce Token Restriction" is likely ON for the OAuth app, which limits the token to APIs',
      '     that have an ACTIVE REST API Access Policy. If the API you need has no active policy, uncheck',
      '     "Enforce Token Restriction" on the app (app-scoped, does not change the shared policies).',
    );
  }
  lines.push(
    `  ${authMethod === 'oauth' ? '5' : '3'}. Writes need WRITE_ENABLED=true AND the user\'s write roles; some tools also need scripting/CMDB/ATF flags.`,
  );
  return lines.join('\n');
}

/** True when a request was cut off by our own timeout (no answer from ServiceNow). */
function isAbort(error: unknown): boolean {
  const e = error as { name?: string; message?: string; cause?: { name?: string } } | undefined;
  return e?.name === 'AbortError' || e?.cause?.name === 'AbortError' || /aborted|timed? ?out/i.test(String(e?.message ?? ''));
}

/**
 * A business-rule or data-policy abort. ServiceNow returns 403 for these, but they are NOT a
 * permissions problem, so we surface them separately and never show the roles/ACL checklist.
 */
export function businessRuleAbortDiagnostic(): string {
  return [
    'This was stopped by server-side logic on the instance, not by your permissions. A business rule or',
    'data policy aborted the write, and that runs for everyone (admins included), so roles do not bypass',
    'it. The rule or policy named above is telling you the actual reason. Typically:',
    '  1. The record state or field combination is not allowed by the process (e.g. only one active task',
    '     at a time, a required field, or a state transition that is not permitted).',
    '  2. Fix it on the process side (adjust the related records or fields), not by adding roles.',
    '  To bypass on purpose, an admin deactivates the rule or runs a fix script with',
    '  current.setWorkflow(false). The REST path runs business rules by design and will not skip them.',
  ].join('\n');
}

// ─── Input validation helpers ────────────────────────────────────────────────

/** Best-effort MIME type from a file extension, for attachments fetched without a content type. */
function guessContentType(fileName: string): string {
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  const map: Record<string, string> = {
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    csv: 'text/csv',
    txt: 'text/plain',
    json: 'application/json',
    xml: 'application/xml',
    html: 'text/html',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    zip: 'application/zip',
  };
  return map[ext] || 'application/octet-stream';
}

/** Validate and sanitize ServiceNow table names (alphanumeric + underscores only) */
export function validateTableName(table: string): string {
  if (!table || typeof table !== 'string' || !TABLE_NAME_PATTERN.test(table)) {
    throw new ServiceNowError(`Invalid table name: "${table}". Must contain only letters, numbers, and underscores.`, 'VALIDATION_ERROR');
  }
  return table;
}

/** Validate ServiceNow sys_id format (32-char hex string) */
export function validateSysId(sysId: string): string {
  if (!sysId || !/^[0-9a-f]{32}$/i.test(sysId)) {
    throw new ServiceNowError(`Invalid sys_id: "${sysId}". Must be a 32-character hex string.`, 'VALIDATION_ERROR');
  }
  return sysId;
}

/** A field name, optionally dot-walked (caller_id.name). Used for sort and group-by arguments. */
export function validateFieldPath(field: string, what = 'field'): string {
  if (!field || !/^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)*$/.test(field)) {
    throw new ServiceNowError(`Invalid ${what}: "${String(field).slice(0, 80)}". Use a field name such as sys_created_on.`, 'VALIDATION_ERROR');
  }
  return field;
}

/** Longest wait a Retry-After header may ask for before we give up waiting and report the limit. */
const MAX_RETRY_AFTER_MS = Number(process.env.NOWAIKIT_MAX_RETRY_AFTER_MS) || 60_000;

/** Retry-After as milliseconds: either delta-seconds or an HTTP date. Undefined when absent or unreadable. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const v = value.trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.max(0, Math.round(Number(v) * 1000));
  const at = Date.parse(v);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/**
 * fetch with a hard deadline that also covers reading the body. Used for the calls that do not go
 * through request(): the OAuth token endpoints and the binary attachment endpoints.
 */
async function fetchWithTimeout<T>(url: string | URL, init: RequestInit, timeoutMs: number, read: (res: Response) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchOnInstance(url, { ...init, signal: controller.signal });
    return await read(res);
  } catch (error) {
    if (isAbort(error) && !(error instanceof ServiceNowError)) {
      throw new ServiceNowError(`No response within ${Math.round(timeoutMs / 1000)}s from ${new URL(String(url)).host}.`, 'REQUEST_TIMEOUT');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Allowlist of safe GlideSystem functions permitted in javascript: query expressions: the current user,
 * and the read-only date helpers (every gs.beginningOf... and gs.endOf... function, e.g. beginningOfThisWeek,
 * plus the *Ago / *AgoStart / *AgoEnd family). Arguments may only be numbers, quotes, commas and dashes.
 */
const SAFE_GS_PATTERN = /^javascript:\s*gs\.(getUserID|getUserName|now|nowDateTime|dateGenerate|(?:beginningOf|endOf)[A-Za-z0-9]{2,40}|(?:days|hours|minutes|months|quarters|years)Ago(?:Start|End)?)\([\d,\s'":-]*\)\s*;?$/i;

/** Validate and sanitize ServiceNow encoded query strings */
export function validateQuery(query: string): string {
  if (!query) return query;
  // Validate javascript: expressions against safe GlideSystem function allowlist
  const jsMatches = query.match(/javascript:[^@^]*/gi);
  if (jsMatches) {
    for (const match of jsMatches) {
      if (!SAFE_GS_PATTERN.test(match.trim())) {
        throw new ServiceNowError(
          `Query contains unsafe JavaScript expression: "${match.substring(0, 60)}…". Only standard GlideSystem date/user functions are allowed.`,
          'VALIDATION_ERROR'
        );
      }
    }
  }
  // Enforce max query length
  if (query.length > 4096) {
    throw new ServiceNowError('Query string exceeds maximum length of 4096 characters.', 'VALIDATION_ERROR');
  }
  return query;
}

/** Row cap for the list helpers that used to send no limit at all. */
const LIST_LIMIT = 1000;

/** One field of a table, as sys_dictionary defines it. */
export interface TableField {
  element: string;
  label: string;
  type: string;
  max_length?: number;
  mandatory: boolean;
  reference?: string;
  display?: boolean;
  inherited_from?: string;
}

function limitNote(hasMore: boolean): { truncated?: true; note?: string } {
  return hasMore
    ? { truncated: true, note: `Showing the first ${LIST_LIMIT} rows. More exist: use query_records with limit and offset to page.` }
    : {};
}


/**
 * Tables whose obvious name is not where the data lives on current releases. When a read of one of
 * these is refused, point the caller (usually a model) at the right table instead of a bare 403.
 */
const TABLE_HINTS: Record<string, string> = {
  sn_vul_remediation_task:
    'Hint: on Vulnerability Response 26.x, remediation tasks (VUL numbers) are stored in sn_vul_vulnerability, not sn_vul_remediation_task. ' +
    'Use get_vulnerability with the VUL number, or query sn_vul_vulnerability.',
};

function tableHintFor(url: string): string | undefined {
  const m = /\/api\/now\/(?:v\d+\/)?table\/([a-z0-9_]+)/i.exec(url);
  return m ? TABLE_HINTS[m[1].toLowerCase()] : undefined;
}

/** ServiceNow keeps at most 65,000 characters in a user preference. */
const MAX_SCRIPT_RESULT = 64_000;

export class ServiceNowClient {
  private baseUrl: string;
  private authMethod: 'oauth' | 'basic';
  private authMode: AuthMode;
  private oauthConfig?: ServiceNowConfig['oauth'];
  private basicConfig?: ServiceNowConfig['basic'];
  private maxRetries: number;
  private retryDelayMs: number;
  private requestTimeoutMs: number;
  private writeTimeoutMs: number;

  /** For impersonation mode: user sys_id to pass in X-Sn-Impersonate */
  private impersonateUserSysId?: string;
  /** For per-user mode: pre-loaded token overrides service-account auth */
  private perUserBearerToken?: string;
  /** Local per-user OAuth only: refresh token + expiry + persist callback (unset for the gateway). */
  private perUserRefreshToken?: string;
  private perUserTokenExpiry?: number;
  private onTokenRefreshed?: ServiceNowConfig['onTokenRefreshed'];

  private accessToken?: string;
  private tokenExpiry?: number;

  /**
   * Name of this instance in the instance manager, set when the manager registers the client. The
   * tool gate uses it to resolve the permission flags of the instance a call really targets.
   */
  instanceName?: string;

  constructor(config: ServiceNowConfig) {
    this.baseUrl = config.instanceUrl.replace(/\/$/, ''); // Remove trailing slash
    this.authMethod = config.authMethod;
    this.authMode = config.authMode || 'service-account';
    this.oauthConfig = config.oauth;
    this.basicConfig = config.basic;
    this.maxRetries = config.maxRetries ?? 3; // honor an explicit 0 (|| would turn 0 back into 3)
    this.retryDelayMs = config.retryDelayMs || 1000;
    this.requestTimeoutMs = config.requestTimeoutMs || Number(process.env.REQUEST_TIMEOUT_MS) || 30000;
    // Writes can run business rules, flows and workflows synchronously, so they get longer by default.
    this.writeTimeoutMs = config.writeTimeoutMs || Number(process.env.WRITE_TIMEOUT_MS) || Math.max(this.requestTimeoutMs, 120000);
    this.impersonateUserSysId = config.impersonateUserSysId;
    this.perUserBearerToken = config.perUserBearerToken;
    this.perUserRefreshToken = config.perUserRefreshToken;
    this.perUserTokenExpiry = config.perUserTokenExpiry;
    this.onTokenRefreshed = config.onTokenRefreshed;
  }

  /**
   * True only for LOCAL per-user OAuth that owns a refresh token + client id (i.e. can renew its
   * own token). The multi-tenant gateway's per-user mode has no refresh token, so this is false
   * there and the injected token is used as-is: the gateway path is unchanged.
   */
  private hasPerUserRefresh(): boolean {
    return this.authMode === 'per-user' && !!this.perUserRefreshToken && !!this.oauthConfig?.clientId;
  }

  /** Renew the per-user access token using the stored refresh token (refresh_token grant). */
  private async refreshPerUserToken(): Promise<void> {
    if (!this.perUserRefreshToken || !this.oauthConfig?.clientId) {
      throw new ServiceNowError('Cannot refresh: no refresh token or OAuth client configured', 'AUTHENTICATION_FAILED');
    }
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: this.oauthConfig.clientId,
      refresh_token: this.perUserRefreshToken,
    });
    // Confidential clients send the secret; public (PKCE) clients omit it.
    if (this.oauthConfig.clientSecret) body.set('client_secret', this.oauthConfig.clientSecret);
    const data = await fetchWithTimeout(`${this.baseUrl}/oauth_token.do`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    }, this.requestTimeoutMs, async (resp) => {
      if (!resp.ok) {
        throw new ServiceNowError(`OAuth token refresh failed: ${resp.status} ${resp.statusText}`, 'AUTHENTICATION_FAILED');
      }
      return await resp.json() as { access_token: string; refresh_token?: string; expires_in?: number };
    });
    this.perUserBearerToken = data.access_token;
    if (data.refresh_token) this.perUserRefreshToken = data.refresh_token; // honour rotation
    const expiresAt = Date.now() + (data.expires_in ? data.expires_in * 1000 * 0.9 : 25 * 60 * 1000);
    this.perUserTokenExpiry = expiresAt;
    try {
      this.onTokenRefreshed?.({ accessToken: this.perUserBearerToken!, refreshToken: this.perUserRefreshToken!, expiresAt });
    } catch { /* persistence is best-effort; never fail the request over it */ }
  }

  /**
   * The ServiceNow instance host this client targets (e.g. "acme.service-now.com").
   * Used to scope per-instance caches so tenants never share discovered schema.
   */
  get instanceHost(): string {
    try { return new URL(this.baseUrl).host.toLowerCase(); } catch { return this.baseUrl.toLowerCase(); }
  }

  /** Public accessor for the resolved instance base URL (no trailing slash), for building UI links. */
  get instanceUrl(): string {
    return this.baseUrl;
  }

  /** Human-facing record URL (opens the form in ServiceNow), not the /api/now REST link. */
  recordUrl(table: string, sysId: string): string {
    return `${this.baseUrl}/${encodeURIComponent(table)}.do?sys_id=${encodeURIComponent(sysId)}`;
  }

  /**
   * Attach a `record_url` deep-link to a record the API just returned, so create/update tool results
   * always give the user a direct link to open the record. Uses `record_url` (not `url`) so it never
   * clobbers a real ServiceNow `url` column. No-op if there's no sys_id.
   */
  attachRecordUrl<T extends Record<string, any>>(table: string, record: T): T {
    if (!record || typeof record !== 'object') return record;
    const raw = (record as any).sys_id;
    const sysId = raw && typeof raw === 'object' ? (raw.value ?? raw.display_value) : raw;
    if (sysId && !(record as any).record_url) {
      try { (record as any).record_url = this.recordUrl(table, String(sysId)); } catch { /* ignore */ }
    }
    return record;
  }

  /**
   * Return the fields that ServiceNow Data Policies make mandatory on a table, so an agent can
   * collect them BEFORE a create/update and avoid the "Data Policy Exception: mandatory fields"
   * error. Reads sys_data_policy_rule (the mandatory rules) and sys_data_policy2 (the condition
   * under which each applies). All server-side, read-only.
   */
  async getMandatoryFields(table: string): Promise<any> {
    const t = validateTableName(table);
    const rules = await this.queryRecords({
      table: 'sys_data_policy_rule',
      query: `table=${t}^mandatory=true`,
      fields: 'field,sys_data_policy',
      limit: 100,
    });
    const rows: any[] = (rules as any).records ?? rules ?? [];
    // Resolve the parent policy conditions once.
    const policyIds = Array.from(new Set(rows.map((r) => (typeof r.sys_data_policy === 'object' ? r.sys_data_policy?.value : r.sys_data_policy)).filter(Boolean)));
    const condByPolicy = new Map<string, { desc?: string; conditions?: string; active?: string }>();
    if (policyIds.length) {
      const pol = await this.queryRecords({
        table: 'sys_data_policy2',
        query: `sys_idIN${policyIds.join(',')}`,
        fields: 'sys_id,short_description,conditions,active',
        limit: 100,
      });
      for (const p of ((pol as any).records ?? pol ?? [])) {
        condByPolicy.set(p.sys_id, { desc: p.short_description, conditions: p.conditions, active: p.active });
      }
    }
    const fields = rows.map((r) => {
      const pid = typeof r.sys_data_policy === 'object' ? r.sys_data_policy?.value : r.sys_data_policy;
      const meta = condByPolicy.get(pid) || {};
      return { field: r.field, applies_when: meta.conditions || 'always', policy: meta.desc, active: meta.active };
    }).filter((f) => f.active !== 'false');
    return {
      table: t,
      mandatory_fields: fields,
      summary: fields.length
        ? `On ${t}, these fields are made mandatory by data policy: ${fields.map((f) => f.field).join(', ')}. Collect them before creating or updating.`
        : `No data-policy mandatory fields found on ${t} (dictionary-level mandatory fields may still apply).`,
    };
  }

  /**
   * Return a copy of this client configured to run as a specific user.
   * Used for per-request user context switching without mutating the shared client.
   */
  withUser(options: { sysId?: string; bearerToken?: string; instanceUrl?: string }): ServiceNowClient {
    const copy = Object.create(Object.getPrototypeOf(this)) as ServiceNowClient;
    Object.assign(copy, this);
    // Multi-tenant: route this request to the caller's own instance (from the
    // delegated context), instead of the server-configured one. SSRF-guarded to
    // ServiceNow hosts (override the suffix allowlist with MT_INSTANCE_ALLOW).
    if (options.instanceUrl) {
      const url = options.instanceUrl.trim().replace(/\/$/, '');
      let host = '';
      try { host = new URL(url).host.toLowerCase(); } catch { host = ''; }
      const suffixes = (process.env.MT_INSTANCE_ALLOW || '.service-now.com')
        .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      const okHost = host !== '' && suffixes.some(s => {
        const suf = s.startsWith('.') ? s : '.' + s;
        return host === suf.slice(1) || host.endsWith(suf);
      });
      if (!/^https:\/\//i.test(url) || !okHost) {
        throw new ServiceNowError(`Delegated instance URL not allowed: ${options.instanceUrl}`, 'VALIDATION_ERROR');
      }
      copy.baseUrl = url;
      // A delegated instance is not the managed one this client was built for.
      copy.instanceName = undefined;
    }
    if (options.sysId) {
      copy.authMode = 'impersonation';
      copy.impersonateUserSysId = options.sysId;
    }
    if (options.bearerToken) {
      copy.authMode = 'per-user';
      copy.perUserBearerToken = options.bearerToken;
      // A per-request injected token (the gateway path) is not ours to refresh: never carry over
      // any refresh state from the base client. Keeps hasPerUserRefresh() false for the gateway.
      copy.perUserRefreshToken = undefined;
      copy.perUserTokenExpiry = undefined;
      copy.onTokenRefreshed = undefined;
    }
    return copy;
  }

  /**
   * Authenticate with ServiceNow using OAuth or Basic Auth
   */
  private async authenticate(): Promise<void> {
    // Per-user mode carries the user's own bearer token (delegated auth):
    // no service-account token acquisition needed.
    if (this.authMode === 'per-user' && this.perUserBearerToken) {
      // Local stored-session OAuth: proactively refresh a token that is expired or within 60s of it.
      // The gateway path has no refresh token (hasPerUserRefresh() === false), so it is untouched.
      if (this.hasPerUserRefresh() && this.perUserTokenExpiry && Date.now() >= this.perUserTokenExpiry - 60_000) {
        await this.refreshPerUserToken();
      }
      return;
    }

    if (this.authMethod === 'basic') {
      // Basic auth doesn't require token acquisition
      return;
    }

    // Check if we have a valid token
    if (this.accessToken && this.tokenExpiry && Date.now() < this.tokenExpiry) {
      return; // Token still valid
    }

    // Acquire OAuth token
    if (!this.oauthConfig?.clientId || !this.oauthConfig?.clientSecret) {
      throw new ServiceNowError(
        'OAuth client ID and secret are required for OAuth authentication',
        'AUTHENTICATION_FAILED'
      );
    }

    // With a username + password: password grant. With only client id + secret: client credentials
    // (ServiceNow Washington DC+, runs as the OAuth app's "OAuth Application User"; needs
    // glide.oauth.inbound.client.credential.grant_type.enabled=true on the instance).
    const useClientCredentials = !this.oauthConfig?.username || !this.oauthConfig?.password;

    const tokenUrl = `${this.baseUrl}/oauth_token.do`;
    const body = useClientCredentials
      ? new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: this.oauthConfig.clientId,
          client_secret: this.oauthConfig.clientSecret,
        })
      : new URLSearchParams({
          grant_type: 'password',
          client_id: this.oauthConfig.clientId,
          client_secret: this.oauthConfig.clientSecret,
          username: this.oauthConfig.username!,
          password: this.oauthConfig.password!,
        });

    try {
      const tokenData = await fetchWithTimeout(tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      }, this.requestTimeoutMs, async (response) => {
       if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new ServiceNowError(
          `OAuth authentication failed: ${response.status} ${response.statusText}` +
            (useClientCredentials
              ? '. No username/password is configured, so NowAIKit used the client_credentials grant: set an "OAuth Application User" on the OAuth app ' +
                'and enable glide.oauth.inbound.client.credential.grant_type.enabled, or add a username and password for the password grant.'
              : /invalid_client/.test(detail) ? ' (invalid_client: check the client id and secret)' : ''),
          'AUTHENTICATION_FAILED'
        );
       }
       return await response.json() as OAuthTokenResponse;
      });
      this.accessToken = tokenData.access_token;
      // Set expiry to 90% of actual expiry time for safety margin
      this.tokenExpiry = Date.now() + (tokenData.expires_in * 1000 * 0.9);

      logger.debug('OAuth token acquired successfully');
    } catch (error) {
      if (error instanceof ServiceNowError) {
        throw error;
      }
      throw new ServiceNowError(
        `OAuth authentication error: ${isAbort(error) ? `the token endpoint did not answer within ${Math.round(this.requestTimeoutMs / 1000)}s` : error instanceof Error ? error.message : 'Unknown error'}`,
        'AUTHENTICATION_FAILED'
      );
    }
  }

  /**
   * Get authorization header for requests.
   * Per-user mode returns the user's own Bearer token directly.
   * Impersonation and service-account modes use the configured service account.
   */
  private getAuthHeader(): string {
    // Per-user: use the individual user's token (highest precedence)
    if (this.authMode === 'per-user' && this.perUserBearerToken) {
      return `Bearer ${this.perUserBearerToken}`;
    }

    if (this.authMethod === 'basic') {
      if (!this.basicConfig?.username || !this.basicConfig?.password) {
        throw new ServiceNowError(
          'Username and password are required for Basic authentication',
          'AUTHENTICATION_FAILED'
        );
      }
      const credentials = Buffer.from(
        `${this.basicConfig.username}:${this.basicConfig.password}`
      ).toString('base64');
      return `Basic ${credentials}`;
    } else {
      if (!this.accessToken) {
        throw new ServiceNowError(
          'OAuth token not available. Call authenticate() first.',
          'AUTHENTICATION_FAILED'
        );
      }
      return `Bearer ${this.accessToken}`;
    }
  }

  /**
   * Returns the X-Sn-Impersonate header value if impersonation mode is active.
   * ServiceNow executes the request in the context of the named user's roles/ACLs.
   */
  private getImpersonateHeader(): string | undefined {
    if (this.authMode === 'impersonation' && this.impersonateUserSysId) {
      return this.impersonateUserSysId;
    }
    return undefined;
  }

  /**
   * Make HTTP request with retry logic
   */
  private async request<T>(
    url: string,
    options: RequestInit = {},
    onHeaders?: (headers: Headers) => void
  ): Promise<T> {
    let lastError: Error | undefined;
    let reauthed = false;   // one-shot OAuth token refresh on a 401
    let lastHttpStatus = 0; // status of the last HTTP error response (0 = no response)
    let retryAfterMs: number | undefined; // what the last 429/503 asked us to wait

    // Central write gate: inside a tool call, every non-GET request is checked against the target
    // instance's permission tiers and the table and field guardrails before it leaves the process.
    const gate = gateOutgoing(options.method || 'GET', url, options.body);
    // Opt-in: a configuration write must not land in a Default update set (NOWAIKIT_UPDATE_SET_GUARD).
    if (gate) await enforceUpdateSet(this, gate.writes);

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const controller = new AbortController();
        const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes((options.method || 'GET').toUpperCase());
        // The timer stays armed until the body has been read, so a stalled body is covered too.
        timeout = setTimeout(() => controller.abort(), isWrite ? this.writeTimeoutMs : this.requestTimeoutMs);

        const extraHeaders: Record<string, string> = {};
        const impersonateHeader = this.getImpersonateHeader();
        if (impersonateHeader) {
          extraHeaders['X-Sn-Impersonate'] = impersonateHeader;
        }

        const response = await fetchOnInstance(url, {
          ...options,
          signal: controller.signal,
          headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json',
            'Authorization': this.getAuthHeader(),
            ...extraHeaders,
            ...options.headers,
          },
        });

        // Handle HTTP errors
        if (!response.ok) {
          lastHttpStatus = response.status;
          retryAfterMs = response.status === 429 || response.status === 503 ? parseRetryAfter(response.headers?.get?.('retry-after')) : undefined;
          const errorText = await response.text();
          let errorMessage = `HTTP ${response.status}: ${response.statusText}`;

          try {
            const errorJson = JSON.parse(errorText);
            if (errorJson.error?.message) {
              errorMessage = errorJson.error.message;
              // ServiceNow puts the ACTUAL reason (data policy, ACL, mandatory/read-only field) in
              // `detail`; `message` is often just the generic "Operation Failed". Surface both.
              if (errorJson.error.detail) {
                errorMessage += `: ${String(errorJson.error.detail).replace(/\s+/g, ' ').trim()}`;
              }
            }
          } catch {
            // Error response wasn't JSON, use status text
          }

          // Map HTTP status to error codes
          let errorCode = 'API_ERROR';
          if (response.status === 401) {
            errorCode = 'AUTHENTICATION_FAILED';
            // OAuth token likely expired or was revoked: refresh once and retry,
            // so a stale token self-heals without any external launcher/relaunch.
            if (this.authMethod === 'oauth' && this.authMode !== 'per-user' && !reauthed) {
              reauthed = true;
              this.accessToken = undefined;
              this.tokenExpiry = undefined;
              try { await this.authenticate(); } catch { /* fall through to the throw below */ }
              continue;
            }
            // Local per-user OAuth that owns a refresh token: renew once and retry. The multi-tenant
            // gateway's injected-token per-user mode has NO refresh token, so hasPerUserRefresh() is
            // false there and this is skipped: the live Copilot path is unchanged.
            if (this.hasPerUserRefresh() && !reauthed) {
              reauthed = true;
              try { await this.refreshPerUserToken(); } catch { /* fall through to the throw below */ }
              continue;
            }
            // Attach the actionable checklist so a bare 401 isn't a dead end.
            if (this.authMethod === 'basic') {
              errorMessage = `${errorMessage}\n\n${basicAuthDiagnostic()}`;
            }
          } else if (response.status === 403) {
            // A business-rule or data-policy abort also returns 403, but it is NOT a permissions
            // problem (business rules run for everyone, admin included, and roles do not bypass them).
            // Label it as an abort and skip the roles/ACL checklist, which is misleading here.
            if (/aborted by Business Rule|Data Policy Exception/i.test(errorMessage)) {
              errorCode = 'OPERATION_ABORTED';
              errorMessage = `${errorMessage}\n\n${businessRuleAbortDiagnostic()}`;
            } else {
              errorCode = 'INSUFFICIENT_PRIVILEGES';
              const hint = tableHintFor(url);
              errorMessage = `${errorMessage}${hint ? `\n\n${hint}` : ''}\n\n${forbiddenDiagnostic(this.authMethod)}`;
            }
          } else if (response.status === 404) {
            errorCode = 'NOT_FOUND';
          } else if (response.status === 400) {
            errorCode = 'INVALID_REQUEST';
          } else if (response.status === 429) {
            errorCode = 'RATE_LIMITED';
            errorMessage = `${errorMessage}. The instance is rate limiting this account` +
              (retryAfterMs !== undefined ? ` and asked for a ${Math.ceil(retryAfterMs / 1000)}s pause (Retry-After)` : '') +
              '. Wait and try again, or raise the REST rate limit rule for this user on the instance.';
          }

          throw new ServiceNowError(errorMessage, errorCode);
        }

        onHeaders?.(response.headers);
        // A successful DELETE (and some other 2xx responses) return 204 No Content with an empty
        // body. Calling response.json() on an empty body throws, which previously surfaced a
        // *successful* delete as a bogus "No Record found"/parse error. Treat an empty or
        // no-content body as a clean, result-less success instead.
        if (response.status === 204) { gate?.done(204); return undefined as T; }
        const text = await response.text();
        if (!text) { gate?.done(response.status); return undefined as T; }
        const parsed = withoutSecrets(JSON.parse(text) as T, url);
        if (gate) {
          const id = (parsed as { result?: { sys_id?: unknown } } | undefined)?.result?.sys_id;
          const sysId = id && typeof id === 'object' ? (id as { value?: unknown }).value : id;
          gate.done(response.status, typeof sysId === 'string' ? sysId : undefined);
        }
        return parsed;

      } catch (error) {
        clearTimeout(timeout);
        lastError = error instanceof Error ? error : new Error('Unknown error');

        // Don't retry on auth errors or invalid requests
        if (error instanceof ServiceNowError) {
          // 403 is not transient (a role/ACL/data-policy denial won't clear in 4s), so fail fast
          // instead of burning ~7s on retries.
          if (['AUTHENTICATION_FAILED', 'INVALID_REQUEST', 'NOT_FOUND', 'INSUFFICIENT_PRIVILEGES', 'OPERATION_ABORTED'].includes(error.code)) {
            gate?.done(lastHttpStatus);
            throw error;
          }
        }

        // Never auto-retry a non-idempotent write when we got no HTTP response (network error, timeout
        // or abort). The write may already have committed on the server, so replaying it can duplicate
        // the effect. A ServiceNowError means the server DID respond; a bare Error means no response.
        const method = (options.method || 'GET').toUpperCase();
        const safeToRetry = method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
        // A write is only replayed when ServiceNow says it did not process it (429 rate limit, 503
        // unavailable). After a 500 the record may already exist, so retrying could create a duplicate.
        const notProcessed = error instanceof ServiceNowError && (lastHttpStatus === 429 || lastHttpStatus === 503);
        if (!safeToRetry && !notProcessed) {
          gate?.done(error instanceof ServiceNowError ? lastHttpStatus : 0);
          throw lastError;
        }

        // The instance told us how long to stay away. If that is longer than we are willing to
        // wait, stop now and say so instead of hitting it again inside the window.
        const asked = error instanceof ServiceNowError ? retryAfterMs : undefined;
        if (asked !== undefined && asked > MAX_RETRY_AFTER_MS) {
          gate?.done(lastHttpStatus);
          throw lastError;
        }

        // Retry on network errors or server errors
        if (attempt < this.maxRetries) {
          // Exponential backoff with jitter, never shorter than the Retry-After the instance sent.
          const backoff = this.retryDelayMs * Math.pow(2, attempt);
          const delay = Math.max(backoff, asked ?? 0) + Math.floor(Math.random() * Math.min(250, this.retryDelayMs / 4));
          logger.warn(`Request failed, retrying in ${delay}ms (attempt ${attempt + 1}/${this.maxRetries})`);
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }
      } finally {
        clearTimeout(timeout);
      }
    }

    gate?.done(lastHttpStatus);

    // Surface the real cause from Node.js fetch failures
    if (lastError) {
      const cause = (lastError as Error & { cause?: Error }).cause;
      if (cause) {
        throw new ServiceNowError(
          `Failed to query records: ${cause.message}`,
          (cause as Error & { code?: string }).code || 'NETWORK_ERROR'
        );
      }
      throw lastError;
    }
    throw new Error('Request failed after retries');
  }

  /** One page of a list. `has_more` says whether further rows match. */
  /**
   * Check the caller's own query while it runs. Queries the server writes itself are left alone.
   * The answer is only used once the check has passed.
   */
  private async checked<T>(table: string, query: string | undefined, sort: string | undefined, run: Promise<T>): Promise<T> {
    const asked = getToolCall();
    // As conditions of its own. The same text inside a value ("nameLIKE...") is only text.
    const at = asked?.query && query ? query.indexOf(asked.query) : -1;
    const own = [
      ...(asked?.query && (at === 0 || (at > 0 && /\^(OR|NQ)?$/.test(query!.slice(0, at)))) ? [asked.query] : []),
      ...(asked?.sort && asked.sort === sort ? [`ORDERBY${sort}`] : []),
    ].join('^');
    if (!own) return run;
    run.catch(() => { /* reported below, after the check */ });
    await refuseIgnoredFields(this, table, own);
    return run;
  }

  private async listPage(url: string, limit: number, offset = 0): Promise<{ rows: ServiceNowRecord[]; has_more: boolean }> {
    // X-Total-Count is how many rows the query matches before access rules hide any, so it is right
    // for "is there another page" (a page can be short of its limit and still not be the last one),
    // but it is not a total to report.
    let matching: number | undefined;
    const response = await this.request<ServiceNowApiResponse<ServiceNowRecord[]>>(url, {}, (headers) => {
      const raw = headers?.get?.('x-total-count');
      if (raw && /^\d+$/.test(raw)) matching = Number(raw);
    });
    const rows = response.result;
    return { rows, has_more: matching === undefined ? rows.length >= limit : offset + limit < matching };
  }

  /** How many records match, counted by the stats API. Throws when it gives no count. */
  private async countOf(table: string, query = ''): Promise<number> {
    const rows = await this.runStats(table, { query });
    const raw = rows[0]?.stats?.count;
    if (raw === undefined || raw === '' || !Number.isFinite(Number(raw))) throw new ServiceNowError(`ServiceNow did not return a record count for ${table}.`, 'QUERY_FAILED');
    return Number(raw);
  }

  /**
   * Query records from a ServiceNow table
   */
  async queryRecords(params: QueryRecordsParams): Promise<QueryRecordsResponse> {
    // Validate inputs
    validateTableName(params.table);
    if (params.query) validateQuery(params.query);

    // Authenticate before making API calls
    await this.authenticate();

    // Build query parameters
    const queryParams = new URLSearchParams();

    if (params.query) {
      queryParams.set('sysparm_query', params.query);
    }

    if (params.fields) {
      queryParams.set('sysparm_fields', params.fields);
    }

    // Return reference fields as readable names, not raw sys_ids. 'all' keeps the sys_id too
    // (as {display_value, value}) so the agent can still act on the record.
    if (params.displayValue) {
      queryParams.set('sysparm_display_value', params.displayValue === 'all' ? 'all' : 'true');
    }

    if (params.limit !== undefined && params.limit > 0) {
      queryParams.set('sysparm_limit', Math.min(params.limit, 1000).toString());
    } else {
      queryParams.set('sysparm_limit', '10'); // Default limit
    }

    if (params.offset !== undefined) {
      queryParams.set('sysparm_offset', params.offset.toString());
    }

    if (params.orderBy) {
      // The sort field is appended to the encoded query, so it must be a field name and nothing else.
      validateFieldPath(params.orderBy.replace(/^-/, ''), 'orderBy');
      // Handle descending sort (prefix with "-")
      if (params.orderBy.startsWith('-')) {
        const field = params.orderBy.substring(1);
        // ServiceNow descending syntax is ORDERBYDESC<field> (not ORDERBY<field>^ORDERBYDESC).
        queryParams.set('sysparm_query',
          params.query
            ? `${params.query}^ORDERBYDESC${field}`
            : `ORDERBYDESC${field}`
        );
      } else {
        queryParams.set('sysparm_query',
          params.query
            ? `${params.query}^ORDERBY${params.orderBy}`
            : `ORDERBY${params.orderBy}`
        );
      }
    }

    const url = `${this.baseUrl}/api/now/table/${params.table}?${queryParams.toString()}`;

    logger.info(`Querying ServiceNow table: ${params.table}`);
    logger.debug(`Query: ${params.query || 'none'}`);

    try {
      const page = await this.checked(params.table, params.query, params.orderBy?.replace(/^-/, ''), this.listPage(url, Number(queryParams.get('sysparm_limit')), params.offset ?? 0));

      return { count: page.rows.length, has_more: page.has_more, records: page.rows };
    } catch (error) {
      if (error instanceof ServiceNowError) {
        throw error;
      }
      throw new ServiceNowError(
        `Failed to query records: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'QUERY_FAILED'
      );
    }
  }

  /**
   * Verify authentication with the least possible privilege. `current_user` is
   * readable by ANY authenticated user regardless of roles/ACLs, so it confirms
   * the credentials work without falsely rejecting low-privilege accounts (which
   * a sys_user/sys_properties read would). Returns the resolved user identity.
   */
  async getCurrentUser(): Promise<{ user_name?: string; user_sys_id?: string; user_display_name?: string; [k: string]: any }> {
    await this.authenticate();
    const url = `${this.baseUrl}/api/now/ui/user/current_user`;
    const response = await this.request<{ result: Record<string, any> }>(url);
    return response.result || {};
  }

  /**
   * Resolve a scope argument to a sys_scope sys_id. Accepts "global", a scope name
   * (e.g. "x_myco_app"), an application display name, or a 32-char sys_id. ServiceNow
   * uses the literal value "global" as the sys_id of the global application.
   */
  async resolveScopeSysId(scope: string): Promise<string> {
    const s = String(scope || '').trim();
    if (!s || s.toLowerCase() === 'global') return 'global';
    if (/^[0-9a-f]{32}$/i.test(s)) return s;
    const resp = await this.queryRecords({ table: 'sys_scope', query: `scope=${qv(s, 'scope')}^ORname=${qv(s, 'scope')}`, limit: 1, fields: 'sys_id,scope,name' });
    const rec = resp.records && resp.records[0];
    if (rec && (rec as any).sys_id) return String((rec as any).sys_id);
    throw new ServiceNowError(`Scope not found: "${scope}". Pass "global", a scope name (e.g. x_myco_app), or a sys_scope sys_id.`, 'INVALID_REQUEST');
  }

  /**
   * Run `fn` with the current user's active application temporarily set to `scope`, then restore it.
   * ServiceNow stamps application-file records (script includes, business rules, client scripts, UI
   * actions/policies, ACLs, etc.) with the CALLER'S current application, NOT any sys_scope in the
   * request body. Over the Table API the only reliable way to target a scope is to switch
   * `apps.current_app` (the Studio/Developer app picker) around the create. This best-effort restores
   * the prior value in a finally block. Note: on a shared integration user, concurrent scoped creates
   * can race on this preference; per-user auth (the gateway default) switches only that user's picker.
   */
  async withCurrentApp<T>(scope: string, fn: () => Promise<T>): Promise<T> {
    const target = await this.resolveScopeSysId(scope);
    const me = await this.getCurrentUser();
    const userSysId = me.user_sys_id;
    if (!userSysId) throw new ServiceNowError('Cannot target a scope: current user sys_id is unavailable.', 'API_ERROR');
    const prefResp = await this.queryRecords({ table: 'sys_user_preference', query: `name=apps.current_app^user=${userSysId}`, limit: 1, fields: 'sys_id,value' });
    const existing = prefResp.records && prefResp.records[0];
    const prefSysId = existing ? String((existing as any).sys_id) : undefined;
    const prior = existing ? String((existing as any).value ?? '') : undefined;
    let createdPrefSysId: string | undefined;
    if (prefSysId) {
      await this.updateRecord('sys_user_preference', prefSysId, { value: target });
    } else {
      const created = await this.createRecord('sys_user_preference', { name: 'apps.current_app', user: userSysId, value: target, type: 'string' });
      createdPrefSysId = created && (created as any).sys_id ? String((created as any).sys_id) : undefined;
    }
    try {
      return await fn();
    } finally {
      try {
        if (prefSysId) await this.updateRecord('sys_user_preference', prefSysId, { value: prior ?? 'global' });
        else if (createdPrefSysId) await this.deleteRecord('sys_user_preference', createdPrefSysId);
      } catch { /* best-effort restore; leaving the picker switched is non-fatal */ }
    }
  }

  /**
   * The fields of a table from sys_dictionary, including those inherited from its parent tables.
   * Throws when the dictionary is not readable.
   */
  async tableFields(tableName: string): Promise<{ tables: string[]; fields: TableField[]; note?: string }> {
    validateTableName(tableName);
    const text = (v: any): string => String((v && typeof v === 'object' ? v.value : v) ?? '');
    const tables = [tableName];
    let note: string | undefined;
    for (let current = tableName; tables.length < 10;) {
      const row = await this.queryRecords({ table: 'sys_db_object', query: `name=${current}`, fields: 'name,super_class.name', limit: 1 })
        .then((r) => r.records[0] as any)
        .catch(() => undefined);
      if (!row) { note = `The parent of ${current} could not be read (sys_db_object), so inherited fields may be missing.`; break; }
      const parent = text(row['super_class.name']);
      if (!parent || tables.includes(parent)) break;
      tables.push(parent);
      current = parent;
    }
    const rows: any[] = [];
    for (let offset = 0; ; offset += LIST_LIMIT) {
      const page = await this.queryRecords({
        table: 'sys_dictionary',
        query: `nameIN${tables.join(',')}^elementISNOTEMPTY^ORDERBYelement^ORDERBYsys_id`,
        fields: 'name,element,column_label,internal_type,max_length,mandatory,reference,display,active',
        limit: LIST_LIMIT,
        ...(offset ? { offset } : {}),
      });
      rows.push(...page.records);
      if (!page.has_more) break;
    }
    // A field defined on the table itself wins over the same field on a parent.
    const byName = new Map<string, any>();
    for (const r of rows) {
      if (text(r.active) === 'false') continue;
      const seen = byName.get(text(r.element));
      if (!seen || tables.indexOf(text(r.name)) < tables.indexOf(text(seen.name))) byName.set(text(r.element), r);
    }
    const fields = [...byName.entries()].map(([element, r]): TableField => ({
      element,
      label: text(r.column_label),
      type: text(r.internal_type),
      ...(text(r.max_length) ? { max_length: Number(text(r.max_length)) } : {}),
      mandatory: text(r.mandatory) === 'true',
      ...(text(r.reference) ? { reference: text(r.reference) } : {}),
      ...(text(r.display) === 'true' ? { display: true } : {}),
      ...(text(r.name) !== tableName ? { inherited_from: text(r.name) } : {}),
    }));
    return { tables, fields, ...(note ? { note } : {}) };
  }

  /**
   * Get table schema/structure
   */
  async getTableSchema(tableName: string): Promise<any> {
    // The name goes into the URL path, so anything but a plain table name could reach another API.
    validateTableName(tableName);
    await this.authenticate();

    const url = `${this.baseUrl}/api/now/table/${tableName}?sysparm_exclude_reference_link=true&sysparm_limit=1`;

    logger.info(`Getting schema for table: ${tableName}`);

    try {
      // One record, for an example value of each field.
      const response = await this.request<ServiceNowApiResponse<any[]>>(url);
      const sample: Record<string, any> = response.result?.[0] ?? {};
      const withSample = (element: string) => (element in sample ? { value_sample: sample[element] } : {});

      const dictionary = await this.tableFields(tableName)
        .catch((err: unknown) => ({ tables: [tableName], fields: [] as TableField[], note: `sys_dictionary could not be read (${(err instanceof Error ? err.message : String(err)).split('\n')[0]})` }));
      if (!dictionary.fields.length) {
        return {
          table: tableName,
          columns: Object.keys(sample).map((element) => ({ element, value_sample: sample[element] })),
          note: `${dictionary.note ?? 'sys_dictionary returned no fields for this table'}. The columns come from one sample record, without types or labels, so some may be missing.`,
        };
      }
      const known = new Set(dictionary.fields.map((f) => f.element));
      return {
        table: tableName,
        inherits_from: dictionary.tables.slice(1),
        columns: [
          ...dictionary.fields.map((f) => ({ ...f, ...withSample(f.element) })),
          ...Object.keys(sample).filter((k) => !known.has(k)).map((element) => ({ element, value_sample: sample[element] })),
        ],
        ...(dictionary.note ? { note: dictionary.note } : {}),
      };
    } catch (error) {
      if (error instanceof ServiceNowError) {
        throw error;
      }
      throw new ServiceNowError(
        `Failed to get table schema: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'QUERY_FAILED'
      );
    }
  }

  /**
   * Get a single record by sys_id
   */
  async getRecord(table: string, sysId: string, fields?: string, displayValue?: boolean | 'all'): Promise<ServiceNowRecord> {
    validateTableName(table);
    validateSysId(sysId);
    await this.authenticate();

    const queryParams = new URLSearchParams();
    if (fields) {
      queryParams.set('sysparm_fields', fields);
    }
    if (displayValue) {
      queryParams.set('sysparm_display_value', displayValue === 'all' ? 'all' : 'true');
    }

    const url = `${this.baseUrl}/api/now/table/${table}/${sysId}${queryParams.toString() ? '?' + queryParams.toString() : ''}`;

    logger.info(`Getting record from ${table}: ${sysId}`);

    try {
      const response = await this.request<ServiceNowApiResponse<ServiceNowRecord>>(url);
      return response.result;
    } catch (error) {
      if (error instanceof ServiceNowError) {
        throw error;
      }
      throw new ServiceNowError(
        `Failed to get record: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'QUERY_FAILED'
      );
    }
  }

  /**
   * Get user details by email or username
   */
  async getUser(userIdentifier: string): Promise<ServiceNowRecord> {
    await this.authenticate();

    // Try user_name, email, or sys_id
    if (/^[0-9a-f]{32}$/i.test(userIdentifier)) {
      return await this.getRecord('sys_user', userIdentifier);
    }
    // Reject encoded-query operators / URL-param injection chars before building the query.
    if (/[\^=&#?]/.test(userIdentifier)) {
      throw new ServiceNowError(`Invalid user identifier: ${userIdentifier}`, 'VALIDATION_ERROR');
    }
    const query = `user_name=${userIdentifier}^ORemail=${userIdentifier}`;
    const params = new URLSearchParams({ sysparm_query: query, sysparm_limit: '1' });
    const url = `${this.baseUrl}/api/now/table/sys_user?${params.toString()}`;

    logger.info(`Looking up user: ${userIdentifier}`);

    try {
      const response = await this.request<ServiceNowApiResponse<ServiceNowRecord[]>>(url);

      if (response.result.length === 0) {
        throw new ServiceNowError(`User not found: ${userIdentifier}`, 'NOT_FOUND');
      }

      return response.result[0];
    } catch (error) {
      if (error instanceof ServiceNowError) {
        throw error;
      }
      throw new ServiceNowError(
        `Failed to get user: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'QUERY_FAILED'
      );
    }
  }

  /**
   * Get group details by name or sys_id
   */
  async getGroup(groupIdentifier: string): Promise<ServiceNowRecord> {
    await this.authenticate();

    // Check if it's a sys_id (32 hex chars) or name
    const isSysId = /^[0-9a-f]{32}$/i.test(groupIdentifier);
    // Reject encoded-query operators / URL-param injection chars (group names may contain
    // spaces, which are safe; ^ = & # are not).
    if (/[\^=&#?]/.test(groupIdentifier)) {
      throw new ServiceNowError(`Invalid group identifier: ${groupIdentifier}`, 'VALIDATION_ERROR');
    }
    const query = isSysId ? `sys_id=${groupIdentifier}` : `name=${groupIdentifier}`;
    const params = new URLSearchParams({ sysparm_query: query, sysparm_limit: '1' });
    const url = `${this.baseUrl}/api/now/table/sys_user_group?${params.toString()}`;

    logger.info(`Looking up group: ${groupIdentifier}`);

    try {
      const response = await this.request<ServiceNowApiResponse<ServiceNowRecord[]>>(url);

      if (response.result.length === 0) {
        throw new ServiceNowError(`Group not found: ${groupIdentifier}`, 'NOT_FOUND');
      }

      return response.result[0];
    } catch (error) {
      if (error instanceof ServiceNowError) {
        throw error;
      }
      throw new ServiceNowError(
        `Failed to get group: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'QUERY_FAILED'
      );
    }
  }

  /**
   * Search CMDB configuration items
   */
  async searchCmdbCi(query?: string, limit: number = 10): Promise<QueryRecordsResponse> {
    if (query) validateQuery(query);
    await this.authenticate();

    const queryParams = new URLSearchParams();
    if (query) {
      queryParams.set('sysparm_query', query);
    }
    queryParams.set('sysparm_limit', Math.min(Number(limit) > 0 ? Number(limit) : 10, 100).toString());

    const url = `${this.baseUrl}/api/now/table/cmdb_ci?${queryParams.toString()}`;

    logger.info('Searching CMDB CIs');

    try {
      const page = await this.checked('cmdb_ci', query, undefined, this.listPage(url, Number(queryParams.get('sysparm_limit'))));

      return { count: page.rows.length, has_more: page.has_more, records: page.rows };
    } catch (error) {
      if (error instanceof ServiceNowError) {
        throw error;
      }
      throw new ServiceNowError(
        `Failed to search CMDB CIs: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'QUERY_FAILED'
      );
    }
  }

  /**
   * Get a specific CMDB configuration item
   */
  async getCmdbCi(ciSysId: string, fields?: string): Promise<ServiceNowRecord> {
    return this.getRecord('cmdb_ci', ciSysId, fields);
  }

  /**
   * List relationships for a CI
   */
  async listRelationships(ciSysId: string): Promise<any> {
    validateSysId(ciSysId);
    await this.authenticate();

    const params = new URLSearchParams({ sysparm_query: `parent=${ciSysId}^ORchild=${ciSysId}`, sysparm_limit: String(LIST_LIMIT) });
    const url = `${this.baseUrl}/api/now/table/cmdb_rel_ci?${params.toString()}`;

    logger.info(`Listing relationships for CI: ${ciSysId}`);

    try {
      const page = await this.listPage(url, LIST_LIMIT);

      return {
        count: page.rows.length,
        has_more: page.has_more,
        relationships: page.rows,
        ...limitNote(page.has_more),
      };
    } catch (error) {
      if (error instanceof ServiceNowError) {
        throw error;
      }
      throw new ServiceNowError(
        `Failed to list relationships: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'QUERY_FAILED'
      );
    }
  }

  /**
   * List discovery schedules
   */
  async listDiscoverySchedules(activeOnly: boolean = false): Promise<any> {
    await this.authenticate();

    const params = new URLSearchParams({ sysparm_limit: String(LIST_LIMIT) });
    if (activeOnly) params.set('sysparm_query', 'active=true');
    const url = `${this.baseUrl}/api/now/table/discovery_schedule?${params.toString()}`;

    logger.info('Listing discovery schedules');

    try {
      const page = await this.listPage(url, LIST_LIMIT);

      return {
        count: page.rows.length,
        has_more: page.has_more,
        schedules: page.rows,
        ...limitNote(page.has_more),
      };
    } catch (error) {
      if (error instanceof ServiceNowError) {
        throw error;
      }
      throw new ServiceNowError(
        `Failed to list discovery schedules: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'QUERY_FAILED'
      );
    }
  }

  /**
   * List MID servers
   */
  async listMidServers(activeOnly: boolean = false): Promise<any> {
    await this.authenticate();

    const params = new URLSearchParams({ sysparm_limit: String(LIST_LIMIT) });
    if (activeOnly) params.set('sysparm_query', 'status=Up');
    const url = `${this.baseUrl}/api/now/table/ecc_agent?${params.toString()}`;

    logger.info('Listing MID servers');

    try {
      const page = await this.listPage(url, LIST_LIMIT);

      return {
        count: page.rows.length,
        has_more: page.has_more,
        mid_servers: page.rows,
        ...limitNote(page.has_more),
      };
    } catch (error) {
      if (error instanceof ServiceNowError) {
        throw error;
      }
      throw new ServiceNowError(
        `Failed to list MID servers: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'QUERY_FAILED'
      );
    }
  }

  /**
   * List active events
   */
  async listActiveEvents(query?: string, limit: number = 10): Promise<QueryRecordsResponse> {
    if (query) validateQuery(query);
    await this.authenticate();

    const queryParams = new URLSearchParams();
    if (query) {
      queryParams.set('sysparm_query', query);
    }
    queryParams.set('sysparm_limit', Math.min(Number(limit) > 0 ? Number(limit) : 10, 1000).toString());

    const url = `${this.baseUrl}/api/now/table/em_event?${queryParams.toString()}`;

    logger.info('Listing active events');

    try {
      const page = await this.checked('em_event', query, undefined, this.listPage(url, Number(queryParams.get('sysparm_limit'))));

      return { count: page.rows.length, has_more: page.has_more, records: page.rows };
    } catch (error) {
      if (error instanceof ServiceNowError) {
        throw error;
      }
      throw new ServiceNowError(
        `Failed to list events: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'QUERY_FAILED'
      );
    }
  }

  /**
   * Get CMDB health dashboard metrics
   */
  async cmdbHealthDashboard(): Promise<any> {
    await this.authenticate();

    logger.info('Getting CMDB health metrics');

    try {
      // Counted by the stats API over the whole class, so nothing here is a sample.
      const [servers, serversWithIp, serversWithOs, serversWithSerial, network, networkWithIp, networkWithMac] = await Promise.all([
        this.countOf('cmdb_ci_server'),
        this.countOf('cmdb_ci_server', 'ip_addressISNOTEMPTY'),
        this.countOf('cmdb_ci_server', 'osISNOTEMPTY'),
        this.countOf('cmdb_ci_server', 'serial_numberISNOTEMPTY'),
        this.countOf('cmdb_ci_network_adapter'),
        this.countOf('cmdb_ci_network_adapter', 'ip_addressISNOTEMPTY'),
        this.countOf('cmdb_ci_network_adapter', 'mac_addressISNOTEMPTY'),
      ]);
      const pct = (part: number, of: number) => (of > 0 ? ((part / of) * 100).toFixed(2) : '0');

      return {
        server_metrics: {
          total: servers,
          with_ip: serversWithIp,
          with_os: serversWithOs,
          with_serial: serversWithSerial,
          ip_completeness: pct(serversWithIp, servers),
          os_completeness: pct(serversWithOs, servers),
        },
        network_metrics: {
          total: network,
          with_ip: networkWithIp,
          with_mac: networkWithMac,
          ip_completeness: pct(networkWithIp, network),
          mac_completeness: pct(networkWithMac, network),
        },
      };
    } catch (error) {
      if (error instanceof ServiceNowError) {
        throw error;
      }
      throw new ServiceNowError(
        `Failed to get CMDB health: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'QUERY_FAILED'
      );
    }
  }

  /**
   * Get service mapping summary
   */
  async serviceMappingSummary(serviceSysId: string): Promise<any> {
    validateSysId(serviceSysId);
    await this.authenticate();

    logger.info(`Getting service mapping summary for: ${serviceSysId}`);

    try {
      // Get service details
      const serviceUrl = `${this.baseUrl}/api/now/table/cmdb_ci_service/${serviceSysId}`;
      const serviceResponse = await this.request<ServiceNowApiResponse<ServiceNowRecord>>(serviceUrl);

      // Get related CIs
      const relatedParams = new URLSearchParams({ sysparm_query: `parent=${serviceSysId}^ORchild=${serviceSysId}`, sysparm_limit: String(LIST_LIMIT) });
      const relatedUrl = `${this.baseUrl}/api/now/table/cmdb_rel_ci?${relatedParams.toString()}`;
      const page = await this.listPage(relatedUrl, LIST_LIMIT);
      let total: number | string = page.rows.length;
      if (page.has_more) {
        total = await this.countOf('cmdb_rel_ci', `parent=${serviceSysId}^ORchild=${serviceSysId}`)
          .catch((err: unknown) => `at least ${page.rows.length} (not counted: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]})`);
      }

      return {
        service: serviceResponse.result,
        related_cis_count: total,
        has_more: page.has_more,
        related_cis: page.rows,
        ...limitNote(page.has_more),
      };
    } catch (error) {
      if (error instanceof ServiceNowError) {
        throw error;
      }
      throw new ServiceNowError(
        `Failed to get service mapping: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'QUERY_FAILED'
      );
    }
  }

  /**
   * Create a change request
   */
  async createChangeRequest(params: any): Promise<ServiceNowRecord> {
    await this.authenticate();

    logger.info('Creating change request');

    const url = `${this.baseUrl}/api/now/table/change_request`;

    try {
      const response = await this.request<ServiceNowApiResponse<ServiceNowRecord>>(url, {
        method: 'POST',
        body: JSON.stringify(params),
      });

      return response.result;
    } catch (error) {
      if (error instanceof ServiceNowError) {
        throw error;
      }
      throw new ServiceNowError(
        `Failed to create change request: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'QUERY_FAILED'
      );
    }
  }

  /**
   * Create a record in any ServiceNow table
   */
  async createRecord(table: string, data: Record<string, any>): Promise<ServiceNowRecord> {
    validateTableName(table);
    await this.authenticate();
    // Field-level mandatory check: reject a create that omits a field this instance genuinely
    // requires at the data layer (dictionary, overrides, data policies). UI policies are ignored
    // on purpose, the Table API never evaluates them. Bypass with NOWAIKIT_SKIP_MANDATORY_CHECK=true.
    const missing = await missingRequiredFields(this, table, data);
    if (missing.length) {
      throw new ServiceNowError(
        `Cannot create ${table}: missing required field(s): ${missing.map(m => `${m.label} (${m.element})`).join(', ')}. Provide these values, or ask the user for them before creating.`,
        'MANDATORY_FIELDS_MISSING'
      );
    }
    logger.info(`Creating record in ${table}`);
    const url = `${this.baseUrl}/api/now/table/${table}`;
    try {
      const response = await this.request<ServiceNowApiResponse<ServiceNowRecord>>(url, {
        method: 'POST',
        body: JSON.stringify(data),
      });
      await this.noteUnsavedValues(table, data, response.result, 'create');
      return this.attachRecordUrl(table, response.result);
    } catch (error) {
      if (error instanceof ServiceNowError) throw error;
      if (isAbort(error)) {
        throw new ServiceNowError(
          `The create in ${table} timed out with no answer from ServiceNow. It may still have been committed: check for the record before trying again, or you may create a duplicate.`,
          'WRITE_UNCONFIRMED'
        );
      }
      throw new ServiceNowError(
        `Failed to create record in ${table}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'CREATE_FAILED'
      );
    }
  }

  /**
   * ACLs and data policies can drop values while the Table API still answers with success. Compare
   * what was sent with what came back, and say so on the record and in the reply of the tool.
   */
  private async noteUnsavedValues(table: string, data: Record<string, any>, result: Record<string, any> | undefined, action: 'create' | 'update'): Promise<void> {
    const warning = await unsavedValuesWarning(this, table, data, result, action);
    if (!warning || !result) return;
    result._write_warning = warning;
    const call = getToolCall();
    if (call && call.internal === 0) (call.writeWarnings ??= []).push(`${table}: ${warning}`);
  }

  /**
   * Update a record in any ServiceNow table
   */
  async updateRecord(table: string, sysId: string, data: Record<string, any>): Promise<ServiceNowRecord> {
    validateTableName(table);
    validateSysId(sysId);
    await this.authenticate();
    logger.info(`Updating record ${sysId} in ${table}`);
    const url = `${this.baseUrl}/api/now/table/${table}/${sysId}`;
    try {
      const response = await this.request<ServiceNowApiResponse<ServiceNowRecord>>(url, {
        method: 'PATCH',
        body: JSON.stringify(data),
      });
      const result = response.result as Record<string, any>;
      await this.noteUnsavedValues(table, data, result, 'update');
      return this.attachRecordUrl(table, result as ServiceNowRecord);
    } catch (error) {
      if (error instanceof ServiceNowError) throw error;
      if (isAbort(error)) {
        // No answer in time. The update may still have committed, so read the record back and say so
        // instead of reporting a failure that invites a retry (or a duplicate follow-up record).
        let detail = 'The record could not be read back.';
        try {
          const fields = Object.keys(data).filter((f) => !JOURNAL_FIELDS.has(f));
          const now = await this.getRecord(table, sysId, fields.join(',') || 'sys_id,sys_updated_on');
          const applied = fields.filter((f) => {
            const v = (now as any)[f];
            return String(v && typeof v === 'object' ? v.value : v ?? '').trim() === String(data[f] ?? '').trim();
          });
          detail = fields.length && applied.length === fields.length
            ? 'Reading the record back shows the requested values, so the update appears to have committed.'
            : `Reading the record back: ${applied.length} of ${fields.length} requested field(s) show the new value.`;
        } catch { /* keep the default detail */ }
        throw new ServiceNowError(
          `The update of ${table} ${sysId} timed out with no answer from ServiceNow and may have committed. ${detail} Check the record before trying again.`,
          'WRITE_UNCONFIRMED'
        );
      }
      throw new ServiceNowError(
        `Failed to update record ${sysId} in ${table}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'UPDATE_FAILED'
      );
    }
  }

  /**
   * Delete a record from any ServiceNow table
   */
  async deleteRecord(table: string, sysId: string): Promise<void> {
    validateTableName(table);
    validateSysId(sysId);
    await this.authenticate();
    logger.info(`Deleting record ${sysId} from ${table}`);
    const url = `${this.baseUrl}/api/now/table/${table}/${sysId}`;
    try {
      await this.request<void>(url, { method: 'DELETE' });
    } catch (error) {
      if (error instanceof ServiceNowError) {
        // ServiceNow returns 404 for BOTH a missing record AND an ACL-denied delete
        // (it hides the record's existence). Disambiguate: if the record is still
        // readable, the delete was rejected by ACLs: an authorization failure, not
        // a missing record.
        if (error.code === 'NOT_FOUND') {
          let stillExists = false;
          try { await this.getRecord(table, sysId, 'sys_id'); stillExists = true; } catch { /* not readable: genuine not-found */ }
          if (stillExists) {
            throw new ServiceNowError(
              `Delete of ${sysId} in ${table} was rejected: the record still exists but you lack delete access. This is an authorization failure (ACL), not a missing record.`,
              'INSUFFICIENT_PRIVILEGES'
            );
          }
        }
        throw error;
      }
      throw new ServiceNowError(
        `Failed to delete record ${sysId} from ${table}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'DELETE_FAILED'
      );
    }
  }

  /**
   * Call Now Assist / Generative AI endpoints (latest release)
   */
  /** Authenticated REST call to any instance path (scoped Scripted REST APIs, A2A, MCP Server Console APIs). Returns parsed JSON. */
  async apiRequest<T = any>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    await this.authenticate();
    const url = `${this.baseUrl}${path.startsWith('/') ? path : '/' + path}`;
    return this.request<T>(url, {
      method: method.toUpperCase(),
      body: body === undefined ? undefined : JSON.stringify(body),
      headers,
    });
  }

  /**
   * One GET whose status matters more than its rows: no retry, and an error status is an answer, not
   * an exception. `total` is the X-Total-Count header. Used by check_visibility.
   */
  async probe(path: string): Promise<{ status: number; total?: number; body: any }> {
    await this.authenticate();
    const impersonate = this.getImpersonateHeader();
    return fetchWithTimeout(`${this.baseUrl}${path}`, {
      headers: { Accept: 'application/json', Authorization: this.getAuthHeader(), ...(impersonate ? { 'X-Sn-Impersonate': impersonate } : {}) },
    }, this.requestTimeoutMs, async (res) => {
      const body = await res.text().then((t) => (t ? JSON.parse(t) : undefined)).catch(() => undefined);
      if (res.status === 401) throw new ServiceNowError(`Not signed in to the instance (HTTP 401).${this.authMethod === 'basic' ? `\n\n${basicAuthDiagnostic()}` : ''}`, 'AUTHENTICATION_FAILED');
      const total = res.headers.get('x-total-count');
      return { status: res.status, total: total !== null && /^\d+$/.test(total) ? Number(total) : undefined, body };
    });
  }

  /** The Authorization header for this client's identity, for bridging to other instance protocols (MCP, A2A). */
  async authorizationHeader(): Promise<string> {
    await this.authenticate();
    return this.getAuthHeader();
  }

  async callNowAssist(endpoint: string, payload: Record<string, any>): Promise<any> {
    await this.authenticate();
    logger.info(`Calling Now Assist endpoint: ${endpoint}`);
    const url = `${this.baseUrl}${endpoint}`;
    try {
      const response = await this.request<any>(url, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      return response;
    } catch (error) {
      if (error instanceof ServiceNowError) throw error;
      throw new ServiceNowError(
        `Now Assist call failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'NOW_ASSIST_ERROR'
      );
    }
  }

  /**
   * Get a Service Catalog item with its variables (label, mandatory, type, choices)
   * via the Service Catalog API. The Table API (getRecord) does not expose variables,
   * so callers cannot tell which fields are required before ordering.
   */
  async getServiceCatalogItem(sysId: string): Promise<any> {
    validateSysId(sysId);
    await this.authenticate();
    const url = `${this.baseUrl}/api/sn_sc/servicecatalog/items/${sysId}`;
    const response = await this.request<any>(url, { method: 'GET' });
    return (response && (response as any).result) || response;
  }

  /**
   * Read Performance Analytics scorecard/indicator data via the PA Scorecards API
   * (GET /api/now/pa/scorecards). This is the supported read API; the legacy
   * /api/now/pa/widget/{sys_id} route is the widget renderer, not a data API.
   */
  async getPaScorecards(params: Record<string, string>): Promise<any> {
    await this.authenticate();
    const qs = new URLSearchParams(params).toString();
    const url = `${this.baseUrl}/api/now/pa/scorecards${qs ? `?${qs}` : ''}`;
    const response = await this.request<any>(url, { method: 'GET' });
    return (response && (response as any).result) || response;
  }

  /**
   * Full Stats/Aggregate API query (GET /api/now/stats/{table}). Returns per-group
   * statistics: count plus averages/sums/mins/maxes of numeric or duration fields, in a
   * SINGLE server-side query, so it never truncates the way a record list does. Duration
   * fields come back pre-formatted by ServiceNow (e.g. "21 14:03:10" = 21d 14h 3m 10s).
   */
  async runStats(
    table: string,
    opts: { groupBy?: string; query?: string; count?: boolean; avgFields?: string[]; sumFields?: string[]; minFields?: string[]; maxFields?: string[]; displayValue?: boolean; minCount?: number },
  ): Promise<any[]> {
    validateTableName(table);
    if (opts.query) validateQuery(opts.query);
    // Field lists go into their own URL parameters, but a stray "^" or "&" has no business there.
    for (const list of [opts.groupBy ? opts.groupBy.split(',') : [], opts.avgFields, opts.sumFields, opts.minFields, opts.maxFields]) {
      for (const f of list ?? []) if (String(f).trim()) validateFieldPath(String(f).trim(), 'field');
    }
    await this.authenticate();
    const params = new URLSearchParams();
    if (opts.groupBy) params.set('sysparm_group_by', opts.groupBy);
    if (opts.count !== false) params.set('sysparm_count', 'true');
    // Readable group labels ("Closed" not "7", "Critical" not "1"). Callers that group by a
    // date field for time buckets should leave this off so the raw datetime stays parseable.
    if (opts.displayValue) params.set('sysparm_display_value', 'true');
    if (opts.avgFields?.length) params.set('sysparm_avg_fields', opts.avgFields.join(','));
    if (opts.sumFields?.length) params.set('sysparm_sum_fields', opts.sumFields.join(','));
    if (opts.minFields?.length) params.set('sysparm_min_fields', opts.minFields.join(','));
    if (opts.maxFields?.length) params.set('sysparm_max_fields', opts.maxFields.join(','));
    // Only groups with at least this many records.
    if (opts.minCount && opts.groupBy) params.set('sysparm_having', `count^${opts.groupBy.split(',')[0]!.trim()}^>^${opts.minCount - 1}`);
    if (opts.query) params.set('sysparm_query', opts.query);
    const url = `${this.baseUrl}/api/now/stats/${table}?${params.toString()}`;
    const response = await this.checked(table, opts.query, undefined, this.request<any>(url));
    const result = response && (response as any).result;
    return Array.isArray(result) ? result : result ? [result] : [];
  }

  /**
   * Run aggregate/stats query on a table (ServiceNow Reporting API)
   */
  async runAggregateQuery(table: string, groupBy: string, _aggregate: string = 'COUNT', query?: string): Promise<any> {
    validateTableName(table);
    if (query) validateQuery(query);
    // An empty group_by is a plain count. Anything else must be a list of field names.
    for (const f of String(groupBy ?? '').split(',')) if (f.trim()) validateFieldPath(f.trim(), 'group_by');
    await this.authenticate();
    const params = new URLSearchParams();
    params.set('sysparm_group_by', groupBy);
    if (query) params.set('sysparm_query', query);
    params.set('sysparm_count', 'true');
    const url = `${this.baseUrl}/api/now/stats/${table}?${params.toString()}`;
    try {
      const response = await this.checked(table, query, undefined, this.request<any>(url));
      return response.result;
    } catch (error) {
      if (error instanceof ServiceNowError) throw error;
      throw new ServiceNowError(
        `Aggregate query failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'QUERY_FAILED'
      );
    }
  }

  /**
   * Natural language search (simplified implementation)
   */
  async naturalLanguageSearch(query: string, limit: number = 10): Promise<any> {
    // For now, search across incidents - in a full implementation,
    // this would use NLP to determine the table and build the query
    logger.info(`Natural language search: ${query}`);

    const searchQuery = `short_descriptionLIKE${query}^ORdescriptionLIKE${query}`;

    return this.queryRecords({
      table: 'incident',
      query: searchQuery,
      limit,
    });
  }

  /**
   * Upload a file attachment to a ServiceNow record via the Attachment API.
   * Accepts base64-encoded content and uploads it as a multipart form.
   */
  async uploadAttachment(
    table: string,
    recordSysId: string,
    fileName: string,
    contentType: string,
    contentBase64: string
  ): Promise<any> {
    // Decode base64 to binary, then hand off to the shared binary uploader.
    const binary = Buffer.from(contentBase64, 'base64');
    return this.uploadAttachmentBuffer(table, recordSysId, fileName, contentType, binary);
  }

  /**
   * Attach a file read straight from local disk (local stdio server only). The bytes never pass
   * through the model's tool call, so size is limited only by NOWAIKIT_UPLOAD_MAX_MB. Access rules
   * (off unless running locally, secret block list, optional folder allowlist) live in local-files.ts.
   */
  async uploadAttachmentFromFile(
    table: string,
    recordSysId: string,
    filePath: string,
    fileName?: string,
    contentType?: string
  ): Promise<any> {
    const file = await readLocalUploadFile(filePath);
    const name = (fileName && fileName.trim()) || basename(file.path);
    const type = contentType || guessContentType(name);
    const result = await this.uploadAttachmentBuffer(table, recordSysId, name, type, file.bytes);
    return result && typeof result === 'object' ? { ...result, source_path: file.path } : result;
  }

  /**
   * Attach a file to a record by fetching its bytes server-side from a URL, so the file content
   * never has to travel through the LLM/tool call as a base64 argument. This is the reliable path
   * for anything larger than a few hundred KB. `sourceHeaders` lets the caller pass auth (e.g. a
   * bearer/basic credential) for any protected URL. Content type is taken from the caller, then
   * the response's Content-Type, then guessed from the file extension.
   */
  async uploadAttachmentFromUrl(
    table: string,
    recordSysId: string,
    fileName: string,
    sourceUrl: string,
    contentType?: string,
    sourceHeaders?: Record<string, string>
  ): Promise<any> {
    // Size cap and deadline for the server-side fetch. Both can be tuned, neither can be switched off.
    const MAX_FETCH_BYTES = (Number(process.env.NOWAIKIT_UPLOAD_MAX_MB) > 0 ? Number(process.env.NOWAIKIT_UPLOAD_MAX_MB) : 50) * 1024 * 1024;
    const timeoutMs = Number(process.env.NOWAIKIT_SOURCE_URL_TIMEOUT_MS) > 0 ? Number(process.env.NOWAIKIT_SOURCE_URL_TIMEOUT_MS) : 60_000;

    let src: URL;
    try {
      src = new URL(sourceUrl);
    } catch {
      throw new ServiceNowError(`source_url is not a valid URL: ${sourceUrl}`, 'INVALID_REQUEST');
    }
    // Check the scheme and the resolved address before anything is sent (safeFetch repeats this on
    // every redirect hop). Loopback, private, link-local and metadata addresses are refused.
    await assertPublicHttpsUrl(src);

    logger.info(`Fetching attachment "${fileName}" from source URL for ${table}:${recordSysId}`);

    const fetched = await safeFetch(src, { headers: sourceHeaders ?? {}, timeoutMs, maxBytes: MAX_FETCH_BYTES });
    const binary = fetched.bytes;

    const responseType = fetched.contentType;
    const resolvedType = contentType || responseType || guessContentType(fileName);

    // Phantom-attachment guard: a protected/expired link (e.g. SharePoint) often returns a tiny
    // HTML/JSON error page with HTTP 200. Uploading that as "document.pdf" creates an empty, broken
    // attachment that looks successful. Reject the obvious cases instead of attaching junk.
    const expectedType = (contentType || guessContentType(fileName)).toLowerCase();
    const expectsBinary = !expectedType.startsWith('text/') && !/json|xml|csv|html/.test(expectedType);
    const looksLikeErrorPage = /text\/html|application\/json|application\/xml/.test(responseType);
    const head = binary.subarray(0, 5).toString('latin1');
    const magicOk =
      !expectedType.includes('pdf') ? true : head.startsWith('%PDF'); // PDFs must start with %PDF
    if (binary.length < 100 && expectsBinary) {
      throw new ServiceNowError(
        `source_url returned only ${binary.length} bytes for "${fileName}" - this is almost certainly an error/redirect page, not the file. ` +
          'The link is likely protected or expired (for SharePoint, use the pre-authorised @microsoft.graph.downloadUrl). Nothing was attached.',
        'ATTACHMENT_SOURCE_NOT_A_FILE'
      );
    }
    if (expectsBinary && looksLikeErrorPage) {
      throw new ServiceNowError(
        `source_url returned ${responseType} but "${fileName}" was expected to be a binary file: this looks like an error page, not the document. Nothing was attached.`,
        'ATTACHMENT_SOURCE_NOT_A_FILE'
      );
    }
    if (!magicOk) {
      throw new ServiceNowError(
        `source_url content is not a valid PDF (missing %PDF header) for "${fileName}". The link likely returned an error page. Nothing was attached.`,
        'ATTACHMENT_SOURCE_NOT_A_FILE'
      );
    }

    return this.uploadAttachmentBuffer(table, recordSysId, fileName, resolvedType, binary);
  }

  /** Shared core: POST raw bytes to ServiceNow's native binary attachment endpoint. */
  private async uploadAttachmentBuffer(
    table: string,
    recordSysId: string,
    fileName: string,
    contentType: string,
    binary: Buffer
  ): Promise<any> {
    validateTableName(table);
    validateSysId(recordSysId);
    await this.authenticate();

    const url = `${this.baseUrl}/api/now/attachment/file?table_name=${encodeURIComponent(table)}&table_sys_id=${encodeURIComponent(recordSysId)}&file_name=${encodeURIComponent(fileName)}`;

    logger.info(`Uploading attachment "${fileName}" (${binary.length} bytes) to ${table}:${recordSysId}`);

    // Same write gate as request(): tier and table guardrails for the record being attached to.
    const gate = gateOutgoing('POST', url);
    if (gate) await enforceUpdateSet(this, gate.writes);
    try {
     return await fetchWithTimeout(url, {
        method: 'POST',
        headers: {
          'Content-Type': contentType,
          'Authorization': this.getAuthHeader(),
          'Accept': 'application/json',
        },
        body: binary,
     }, this.writeTimeoutMs, async (response) => {
      gate?.done(response.status);
      if (!response.ok) {
        const errorText = await response.text();
        let errorMessage = `HTTP ${response.status}: ${response.statusText}`;
        try {
          const errorJson = JSON.parse(errorText);
          if (errorJson.error?.message) {
            errorMessage = errorJson.error.message;
            if (errorJson.error.detail) errorMessage += `: ${String(errorJson.error.detail).replace(/\s+/g, ' ').trim()}`;
          }
        } catch {
          // ignore parse error
        }
        throw new ServiceNowError(errorMessage, 'ATTACHMENT_UPLOAD_FAILED');
      }

      const data = await response.json() as any;
      const rec = data.result ?? data;
      // Hash of exactly what was sent, so the caller can confirm the attachment matches the source.
      const sha256 = createHash('sha256').update(binary).digest('hex');
      return rec && typeof rec === 'object' ? { ...rec, sha256, size_bytes: binary.length } : rec;
     });
    } catch (error) {
      if (error instanceof ServiceNowError) throw error;
      throw new ServiceNowError(
        `Failed to upload attachment: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'ATTACHMENT_UPLOAD_FAILED'
      );
    }
  }

  /** Fetch an existing attachment's metadata + raw bytes, server-side (no LLM involvement). */
  private async fetchAttachment(attachmentSysId: string): Promise<{ meta: any; bytes: Buffer }> {
    await this.authenticate();
    const id = validateSysId(attachmentSysId);

    // Metadata (file_name, content_type, size) via the attachment record.
    const meta = await fetchWithTimeout(`${this.baseUrl}/api/now/attachment/${encodeURIComponent(id)}`, {
      headers: { Authorization: this.getAuthHeader(), Accept: 'application/json' },
    }, this.requestTimeoutMs, async (metaRes) => {
      if (!metaRes.ok) {
        throw new ServiceNowError(
          metaRes.status === 404 ? `Attachment not found: ${id}` : `HTTP ${metaRes.status}: ${metaRes.statusText}`,
          metaRes.status === 404 ? 'NOT_FOUND' : 'ATTACHMENT_READ_FAILED'
        );
      }
      return ((await metaRes.json()) as any).result ?? {};
    });

    // Raw bytes via the binary file endpoint. Downloads get the longer write deadline.
    const bytes = await fetchWithTimeout(`${this.baseUrl}/api/now/attachment/${encodeURIComponent(id)}/file`, {
      headers: { Authorization: this.getAuthHeader() },
    }, this.writeTimeoutMs, async (fileRes) => {
      if (!fileRes.ok) {
        throw new ServiceNowError(`HTTP ${fileRes.status}: ${fileRes.statusText}`, 'ATTACHMENT_READ_FAILED');
      }
      return Buffer.from(await fileRes.arrayBuffer());
    });
    return { meta, bytes };
  }

  /**
   * Copy an existing ServiceNow attachment onto another record, entirely server-side. The bytes
   * are fetched from the source attachment and re-posted to the target, so nothing passes through
   * the LLM/tool call. Great for "attach the same document from the RITM onto the KB".
   */
  async copyAttachment(
    attachmentSysId: string,
    targetTable: string,
    targetRecordSysId: string,
    newFileName?: string
  ): Promise<any> {
    const { meta, bytes } = await this.fetchAttachment(attachmentSysId);
    const fileName = newFileName || meta.file_name || `attachment-${attachmentSysId}`;
    const contentType = meta.content_type || guessContentType(fileName);
    logger.info(`Copying attachment ${attachmentSysId} (${bytes.length} bytes) to ${targetTable}:${targetRecordSysId}`);
    return this.uploadAttachmentBuffer(targetTable, targetRecordSysId, fileName, contentType, bytes);
  }

  /**
   * Read an existing ServiceNow attachment and return its text content when the file is text-based
   * (txt/csv/json/xml/html/md). For binary formats (PDF/DOCX/images) it returns metadata plus a note
   * rather than dumping bytes, since those need a dedicated extractor. All server-side.
   */
  async readAttachment(attachmentSysId: string, maxChars = 200_000): Promise<any> {
    const { meta, bytes } = await this.fetchAttachment(attachmentSysId);
    const ct = String(meta.content_type || guessContentType(meta.file_name || '')).toLowerCase();
    const name = String(meta.file_name || '').toLowerCase();
    const isTextual =
      ct.startsWith('text/') ||
      /json|xml|csv|html|yaml|markdown|javascript|x-www-form-urlencoded/.test(ct) ||
      /\.(txt|csv|json|xml|html?|md|log|yaml|yml|tsv)$/.test(name);

    const base = {
      attachment_sys_id: attachmentSysId,
      file_name: meta.file_name,
      content_type: meta.content_type,
      size_bytes: bytes.length,
    };

    if (isTextual) {
      const text = bytes.toString('utf8');
      const truncated = text.length > maxChars;
      return {
        ...base,
        text: truncated ? text.slice(0, maxChars) : text,
        truncated,
        summary: `Read ${bytes.length} bytes of text from "${meta.file_name}"${truncated ? ` (truncated to ${maxChars} chars)` : ''}`,
      };
    }

    return {
      ...base,
      text: null,
      extractable: false,
      note:
        `"${meta.file_name}" is a binary format (${meta.content_type}) that needs a dedicated text extractor. ` +
        'Use copy_attachment to move it between records, or process the file where it was uploaded.',
    };
  }

  /**
   * Execute multiple REST API operations in a single HTTP call (Batch API).
   * Uses /api/now/v1/batch. Bodies go up Base64-encoded and come back decoded. More than 50
   * operations are split into several batches. Results keep the order of `operations`, and
   * anything ServiceNow did not run comes back with status_code 0 and an error.
   */
  async batchRequest(operations: Array<{ id: string; method: string; url: string; body?: any }>): Promise<any> {
    await this.authenticate();
    logger.info(`Executing batch request with ${operations.length} operations`);
    const batchId = `nowaikit_${Date.now()}`;
    const ops = operations.map((op, i) => ({ ...op, id: op.id ? String(op.id) : `${batchId}_${i}` }));
    const url = `${this.baseUrl}/api/now/v1/batch`;
    const all: BatchResult[] = [];
    try {
      for (let i = 0; i < ops.length; i += BATCH_MAX_REQUESTS) {
        const chunk = ops.slice(i, i + BATCH_MAX_REQUESTS);
        const payload = buildBatchPayload(chunk, i === 0 ? batchId : `${batchId}_${i / BATCH_MAX_REQUESTS}`);
        const response = await this.request<any>(url, { method: 'POST', body: JSON.stringify(payload) });
        all.push(...parseBatchResponse(response));
      }
    } catch (error) {
      if (error instanceof ServiceNowError) throw error;
      throw new ServiceNowError(
        `Batch request failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        'BATCH_FAILED'
      );
    }
    const results = orderResults(ops, all);
    const failed = results.filter((r) => r.status_code === 0 || r.status_code >= 400).length;
    return {
      batch_id: batchId,
      total: operations.length,
      results,
      ...(failed ? { failed } : {}),
    };
  }

  /**
   * Execute a server-side script via the Background Script API.
   * Useful for GlideQuery, GlideAggregate, and complex operations.
   */
  async executeScript(script: string, scope?: string): Promise<any> {
    // Running server-side code is the scripting tier, whichever tool asks for it. Inside a tool call
    // this is checked here, at the one place every script execution passes through.
    if (getToolCall()) requireScripting('Running a server-side script needs the scripting tier.');
    await this.authenticate();

    // ServiceNow has NO supported REST endpoint for running arbitrary background scripts. The only
    // reliable server-side path is an optional helper the customer installs and reviews: a scoped,
    // secured Scripted REST API. Point us at it with SCRIPT_EXEC_ENDPOINT (e.g. "/api/x_nowaikit/exec")
    // and this executes through it; otherwise we fail with a clear, actionable message rather than
    // silently hitting a non-existent endpoint (the previous implementation targeted a bogus
    // sys_script_execution table wrapped in a malformed Batch request and never worked).
    // 1) Optional customer-installed helper (a scoped, secured Scripted REST API) if configured.
    const endpoint = process.env.SCRIPT_EXEC_ENDPOINT;
    if (endpoint) {
      logger.info('Executing server-side script via SCRIPT_EXEC_ENDPOINT');
      const url = `${this.baseUrl}${endpoint.startsWith('/') ? endpoint : '/' + endpoint}`;
      const response = await this.request<any>(url, {
        method: 'POST',
        body: JSON.stringify({ script, scope: scope || 'global' }),
      });
      return { status: 200, output: (response && response.result !== undefined) ? response.result : response, scope: scope || 'global' };
    }

    // 2) Default (no install): run via a one-time, self-terminating scheduled job. ServiceNow has no
    // REST endpoint to run background scripts, but the SCHEDULER is a separate path: and the job record
    // is created with the Table API, which works. The wrapper leaves the result in a temporary user
    // preference, then deactivates and deletes the job.
    return await this.executeViaScheduledJob(script);
  }

  private async executeViaScheduledJob(script: string): Promise<any> {
    const runId = `nwk_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e9).toString(36)}`;
    const jobName = `NowAIKit exec ${runId}`;
    const pref = `nowaikit.exec.${runId}`;
    // The result travels in a user preference of the person who runs the script. Not in a system property:
    // adding or deleting one clears the cache on every node and lands in the current update set.
    const wrapper =
      `var __r, __e = null;\n` +
      `try { __r = (function(){\n${script}\n})(); } catch (e) { __e = '' + e; }\n` +
      `var __j = new GlideRecord('sysauto_script'); var __has = __j.get('name', ${JSON.stringify(jobName)});\n` +
      `try {\n` +
      `  var __v = JSON.stringify({ ok: __e === null, result: (__r === undefined ? null : __r), error: __e });\n` +
      `  if (__v.length > ${MAX_SCRIPT_RESULT}) __v = JSON.stringify({ ok: false, result: null, error: 'The script ran, but its result is too long to return (' + __v.length + ' characters, the limit is ${MAX_SCRIPT_RESULT}). Return less, for example a count or the first rows.' });\n` +
      `  var __u = new GlideRecord('sys_user'); var __owner = (__has && __u.get('user_name', '' + __j.sys_created_by)) ? '' + __u.sys_id : gs.getUserID();\n` +
      `  var __p = new GlideRecord('sys_user_preference'); __p.initialize(); __p.name = ${JSON.stringify(pref)}; __p.user = __owner; __p.type = 'string'; __p.value = __v; __p.insert();\n` +
      `} catch (ig) {}\n` +
      `try { if (__has) { __j.active = false; __j.deleteRecord(); } } catch (ig) {}\n`;
    const nowGmt = new Date().toISOString().replace('T', ' ').slice(0, 19);

    let jobSysId: string | undefined;
    try {
      // The job and its result are this server's own plumbing, so the operator's table
      // guardrails (which describe what an agent may touch) do not apply to them. The tier does.
      const job = await withInternalWrites(() => this.createRecord('sysauto_script', {
        name: jobName, script: wrapper, active: 'true', run_type: 'once', run_start: nowGmt,
      }));
      jobSysId = (job as any)?.sys_id;
    } catch (e) {
      throw new ServiceNowError(
        `Server-side script execution needs to create a one-time scheduled job (sysauto_script), but that ` +
        `write was rejected: ${e instanceof Error ? e.message : String(e)}. ` +
        `Alternatives: use the Table API tools for data changes, run it in ServiceNow (Scripts - Background), ` +
        `or install the optional script-exec helper and set SCRIPT_EXEC_ENDPOINT.`,
        'SCRIPT_EXEC_UNAVAILABLE',
      );
    }

    // Poll for the result (scheduler latency is typically a few to ~60s).
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3000));
      const res = await this.queryRecords({ table: 'sys_user_preference', query: `name=${pref}`, fields: 'sys_id,value', limit: 1 });
      if (res.count > 0) {
        const rec = res.records[0] as any;
        try { await withInternalWrites(() => this.deleteRecord('sys_user_preference', rec.sys_id)); } catch { /* leave it */ }
        let parsed: any;
        try { parsed = JSON.parse(rec.value); } catch { parsed = { ok: true, result: rec.value }; }
        return { status: 200, ...parsed, via: 'scheduled-job' };
      }
    }
    throw new ServiceNowError(
      `Script was scheduled (sysauto_script "${jobName}"${jobSysId ? ' ' + jobSysId : ''}) but did not report a ` +
      `result within 90s: the scheduler may be backed up or the script was blocked by instance hardening. ` +
      `Check the job and its output on the instance.`,
      'SCRIPT_EXEC_TIMEOUT',
    );
  }

  /**
   * Natural language update (simplified implementation)
   */
  async naturalLanguageUpdate(_instruction: string, _table: string): Promise<any> {
    // This is a simplified implementation - a full version would parse
    // the instruction to extract record identifier and field updates
    logger.warn('Natural language update uses best-effort parsing; verify the result before applying');

    throw new ServiceNowError(
      'Natural language update requires custom parsing logic - not yet implemented',
      'NOT_IMPLEMENTED'
    );
  }
}
