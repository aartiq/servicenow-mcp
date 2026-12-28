/**
 * Wire-level half of the central tool gate.
 *
 * executeTool() checks a tool's declared tier before dispatch. This module checks what a tool call
 * actually sends: the HTTP client hands every non-GET request here before it leaves the process.
 * That is how the table classifier (script tables need the scripting tier, cmdb_* needs the CMDB
 * tier) and the operator's table and field guardrails reach every write path, including the generic
 * record tools, batch_request sub-requests, import_cmdb_data and push_artifact.
 *
 * Only active inside a tool call. The client used on its own (the SDK export, the CLI) is not gated.
 */
import { ServiceNowError } from './errors.js';
import { getToolCall, type ObservedWrite } from './call-context.js';
import { assertWriteAllowed } from './guardrails.js';
import { requireCmdbWrite, requireScripting, requireWrite } from './permissions.js';
import { isCmdbTable, isScriptTable, isValidTableName, scriptFieldIn } from './table-tiers.js';
import { isProtectedTable } from './write-confirm.js';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** APIs whose writes are checked per table (or are catalog orders). Other paths in a batch need the scripting tier. */
const BATCH_DATA_APIS = [
  /^\/api\/now\/(?:v\d+\/)?(?:table|import|attachment|cmdb|identifyreconcile)(?:\/|$)/i,
  /^\/api\/sn_sc\/(?:v\d+\/)?servicecatalog\//i,
  /^\/api\/now\/aisa\/search\/?$/i,
];

/** POST endpoints that only read: the request body is a search, nothing on the instance changes. */
const READ_ONLY_POSTS = [/^\/api\/now\/aisa\/search\/?$/i];

function asFields(body: unknown): Record<string, unknown> | undefined {
  let b = body;
  if (typeof b === 'string') {
    try { b = JSON.parse(b); } catch { return undefined; }
  }
  return b && typeof b === 'object' && !Array.isArray(b) ? (b as Record<string, unknown>) : undefined;
}

/** Check one table write against the tiers and the guardrails. Throws when it is not allowed. */
export function assertTableWrite(table: string, fields?: Record<string, unknown>, opts: { internal?: boolean } = {}): void {
  if (!isValidTableName(table)) {
    throw new ServiceNowError(`Invalid table name: "${String(table).slice(0, 80)}". Use letters, numbers and underscores only.`, 'VALIDATION_ERROR');
  }
  requireWrite();
  const codeField = scriptFieldIn(fields, table);
  if (isScriptTable(table)) {
    requireScripting(`Table "${table}" holds scripts or access rules, so writing to it needs the scripting tier.`);
  } else if (codeField) {
    requireScripting(`Field "${codeField}" on "${table}" holds a script, so writing it needs the scripting tier.`);
  }
  if (isCmdbTable(table)) {
    requireCmdbWrite(`Table "${table}" is a CMDB table, so writing to it needs the CMDB tier.`);
  }
  if (!opts.internal) assertWriteAllowed(table, fields);
  // Protected tables need a confirmed call. The gate turns this refusal into a plan with a token.
  const call = getToolCall();
  if (!opts.internal && call && !call.confirmed && isProtectedTable(table)) {
    const err = new ServiceNowError(`Writes to the protected table "${table}" need a confirmation.`, 'CONFIRMATION_REQUIRED');
    (err as ServiceNowError & { protectedTable?: string }).protectedTable = table;
    throw err;
  }
}

interface WireRequest { method: string; path: string; search: URLSearchParams; body?: unknown }

function parseTarget(url: string): { path: string; search: URLSearchParams } {
  // Relative paths (batch sub-requests) and full URLs both parse against a placeholder origin.
  const u = new URL(url, 'https://instance.invalid');
  return { path: u.pathname, search: u.searchParams };
}

/**
 * Check one outgoing write. Returns the write record to complete once the response is in, or
 * undefined when the request is a read or there is no tool call to gate.
 */
function checkOne(req: WireRequest, writes: ObservedWrite[], internal: boolean): ObservedWrite | undefined {
  const method = req.method.toUpperCase();
  if (READ_METHODS.has(method)) return undefined;
  const path = req.path;
  if (method === 'POST' && READ_ONLY_POSTS.some((re) => re.test(path))) return undefined;
  const record: ObservedWrite = { method, path };
  const block = (err: unknown): never => {
    record.blocked = err instanceof ServiceNowError ? err.code : 'BLOCKED';
    writes.push(record);
    throw err;
  };

  try {
    // Encoded dot segments or slashes can make a path mean a different table to the instance than to us.
    if (/\/\.\.?(\/|$)|%2e|%2f|%5c/i.test(path)) {
      throw new ServiceNowError(`Refusing a write to a path with dot segments or encoded separators: ${path.slice(0, 120)}`, 'VALIDATION_ERROR');
    }
    let m: RegExpExecArray | null;
    if ((m = /^\/api\/now\/(?:v\d+\/)?table\/([^/]+)(?:\/([^/]+))?\/?$/i.exec(path))) {
      record.table = m[1];
      if (m[2]) record.sys_id = m[2];
      delete record.path;
      assertTableWrite(m[1], asFields(req.body), { internal });
    } else if ((m = /^\/api\/now\/(?:v\d+\/)?import\/([^/]+)/i.exec(path))) {
      // Import Set API: the row lands in a staging table and a transform map decides the target.
      record.table = m[1];
      assertTableWrite(m[1], asFields(req.body), { internal });
    } else if ((m = /^\/api\/now\/(?:v\d+\/)?cmdb\/instance\/([^/]+)(?:\/([^/]+))?/i.exec(path))) {
      record.table = m[1];
      if (m[2]) record.sys_id = m[2];
      requireCmdbWrite(`The CMDB Instance API writes configuration items, so it needs the CMDB tier.`);
      const attrs = asFields(req.body)?.['attributes'];
      if (!internal) assertWriteAllowed(m[1], asFields(attrs));
    } else if (/^\/api\/now\/(?:v\d+\/)?identifyreconcile/i.test(path)) {
      requireCmdbWrite('The Identification and Reconciliation API writes configuration items, so it needs the CMDB tier.');
      const items = asFields(req.body)?.['items'];
      if (Array.isArray(items)) {
        for (const item of items) {
          const cls = String((item as Record<string, unknown>)?.['className'] ?? '');
          if (!cls) continue;
          record.table = record.table ?? cls;
          if (!internal) assertWriteAllowed(cls, asFields((item as Record<string, unknown>)?.['values']));
        }
      }
    } else if ((m = /^\/api\/now\/(?:v\d+\/)?attachment(?:\/([^/]+))?/i.exec(path))) {
      requireWrite();
      const table = req.search.get('table_name');
      if (method === 'DELETE') {
        record.table = 'sys_attachment';
        if (m[1]) record.sys_id = m[1];
        if (!internal) assertWriteAllowed('sys_attachment');
      } else if (table) {
        record.table = table;
        const id = req.search.get('table_sys_id');
        if (id) record.sys_id = id;
        if (!isValidTableName(table)) throw new ServiceNowError(`Invalid table name: "${table.slice(0, 80)}".`, 'VALIDATION_ERROR');
        if (!internal) assertWriteAllowed(table);
      }
    }
    // Any other non-GET path (scripted REST, CI/CD, catalog ordering, AI search) is governed by the
    // tool's declared tier in executeTool, not by a table rule.
  } catch (err) {
    block(err);
  }
  writes.push(record);
  return record;
}

/** A batch payload carries its own requests: check each one as if it had been sent on its own. */
function checkBatch(body: unknown, writes: ObservedWrite[], internal: boolean): void {
  const payload = asFields(body);
  const requests = payload?.['rest_requests'];
  if (!Array.isArray(requests)) return;
  for (const r of requests) {
    const sub = (r ?? {}) as Record<string, unknown>;
    const method = String(sub['method'] ?? 'GET').toUpperCase();
    if (READ_METHODS.has(method)) continue;
    let subBody: unknown = sub['body'];
    if (typeof subBody === 'string' && subBody) {
      try { subBody = Buffer.from(subBody, 'base64').toString('utf8'); } catch { /* leave as sent */ }
    }
    const target = parseTarget(String(sub['url'] ?? ''));
    // A batch inside a batch would hide its writes from this check.
    if (/^\/api\/now\/(?:v\d+\/)?batch/i.test(target.path)) {
      throw new ServiceNowError('A batch request cannot contain another batch request.', 'VALIDATION_ERROR');
    }
    requireWrite();
    // A batch can name any API path. The record APIs below are judged table by table in checkOne.
    // Anything else (scripted REST APIs, the script execution helper, CI/CD, GraphQL) can run or
    // deploy code, or write tables this gate cannot see, so in a batch it needs the scripting tier.
    if (!BATCH_DATA_APIS.some((re) => re.test(target.path))) {
      requireScripting(`A batch write to ${target.path.slice(0, 80)} is not a record API call this server can check table by table, so it needs the scripting tier.`);
    }
    checkOne({ method, path: target.path, search: target.search, body: subBody }, writes, internal);
  }
}

/**
 * Gate an outgoing request. Call before sending; call `done(status, sysId)` on the returned handle
 * once the response is in. No-op (undefined) for reads and outside a tool call.
 */
export function gateOutgoing(method: string, url: string, body?: unknown): { writes: ObservedWrite[]; done(status: number, sysId?: string): void } | undefined {
  const ctx = getToolCall();
  if (!ctx) return undefined;
  const m = (method || 'GET').toUpperCase();
  if (READ_METHODS.has(m)) return undefined;
  const internal = ctx.internal > 0;
  const target = parseTarget(url);

  if (/^\/api\/now\/(?:v\d+\/)?batch\/?$/i.test(target.path)) {
    const before = ctx.writes.length;
    checkBatch(body, ctx.writes, internal);
    const mine = ctx.writes.slice(before);
    return { writes: mine, done: (status) => { for (const w of mine) w.status = status; } };
  }

  const record = checkOne({ method: m, path: target.path, search: target.search, body }, ctx.writes, internal);
  if (!record) return undefined;
  return {
    writes: [record],
    done: (status, sysId) => {
      record.status = status;
      if (sysId && !record.sys_id) record.sys_id = sysId;
    },
  };
}
