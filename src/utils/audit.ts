/**
 * Append-only audit log for mutating operations.
 *
 * Writes one JSON object per line to NOWAIKIT_AUDIT_LOG (default
 * ~/.config/nowaikit/audit.jsonl). The tool gate in executeTool() writes one entry for every call
 * to a write tool, and for any other call that sent a write, so no tool can skip it.
 *
 * Each entry records who/what/where/when without storing payloads: argument and field VALUES are
 * hashed, only NAMES are kept in the clear, so the log is safe to retain for compliance/MSP use.
 *
 *   ts            ISO timestamp
 *   instance      name of the instance the call actually targeted (not the "current" one)
 *   instance_host host of that instance
 *   tool          tool that ran (the real tool, never "run_tool"); `via` names the outer tool
 *   action        create | update | delete | execute
 *   table, sys_id first record written, where known
 *   writes        every write sent during the call (method, table or path, sys_id, HTTP status)
 *   result        ok | error | refused (refused = stopped by a permission tier or a guardrail)
 *   error_code, error
 *   user          delegated user, when the call ran under a gateway identity
 *   field_names, payload_hash, dry_run, duration_ms
 *
 * The file is created with mode 0600 (owner only) and rotated by size: when it passes
 * NOWAIKIT_AUDIT_MAX_MB (default 10) it becomes audit.jsonl.1, older files shift up, and
 * NOWAIKIT_AUDIT_KEEP (default 5) rotated files are kept.
 *
 * Set NOWAIKIT_AUDIT_DISABLED=true to turn it off.
 */
import { appendFile, chmod, mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { logger } from './logging.js';

export interface AuditWrite {
  method: string;
  table?: string;
  sys_id?: string;
  path?: string;
  status?: number;
  blocked?: string;
}

export interface AuditEntry {
  instance: string;
  instance_host?: string;
  tool: string;
  via?: string;
  action: 'create' | 'update' | 'delete' | 'execute' | string;
  table?: string;
  sys_id?: string;
  writes?: AuditWrite[];
  field_names?: string[];
  payload_hash?: string;
  dry_run?: boolean;
  result?: 'ok' | 'error' | 'refused';
  error_code?: string;
  error?: string;
  user?: string;
  duration_ms?: number;
}

export function auditPath(): string {
  return process.env.NOWAIKIT_AUDIT_LOG || join(homedir(), '.config', 'nowaikit', 'audit.jsonl');
}

export function hashPayload(fields?: Record<string, unknown>): string | undefined {
  if (!fields) return undefined;
  try {
    return createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 16);
  } catch {
    return undefined;
  }
}

function positive(envVar: string, fallback: number): number {
  const n = Number(process.env[envVar]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Shift audit.jsonl -> .1 -> .2 ... when the live file has grown past the size limit. */
async function rotateIfNeeded(path: string): Promise<void> {
  const maxBytes = positive('NOWAIKIT_AUDIT_MAX_MB', 10) * 1024 * 1024;
  const keep = Math.floor(positive('NOWAIKIT_AUDIT_KEEP', 5));
  let size = 0;
  try { size = (await stat(path)).size; } catch { return; }
  if (size < maxBytes) return;
  await rm(`${path}.${keep}`, { force: true });
  for (let i = keep - 1; i >= 1; i--) {
    try { await rename(`${path}.${i}`, `${path}.${i + 1}`); } catch { /* no such generation */ }
  }
  await rename(path, `${path}.1`);
}

// Appends are serialised so rotation never races a write from a concurrent tool call.
let queue: Promise<void> = Promise.resolve();

/** Append an audit entry. Best-effort: never throws into the caller. */
export async function appendAudit(entry: AuditEntry, fields?: Record<string, unknown>): Promise<void> {
  if (process.env.NOWAIKIT_AUDIT_DISABLED === 'true') return;
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    ...entry,
    field_names: entry.field_names ?? (fields ? Object.keys(fields) : undefined),
    payload_hash: entry.payload_hash ?? hashPayload(fields),
  }) + '\n';
  const write = async () => {
    try {
      const path = auditPath();
      // Owner-only directory when we are the ones creating it; an existing directory is left alone.
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await rotateIfNeeded(path);
      await appendFile(path, line, { encoding: 'utf8', mode: 0o600 });
      // mode only applies on creation: tighten a file an older version left world-readable.
      try { await chmod(path, 0o600); } catch { /* Windows, or not the owner */ }
    } catch (err) {
      logger.warn(`Audit log write failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  queue = queue.then(write, write);
  return queue;
}
