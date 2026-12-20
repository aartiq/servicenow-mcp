/**
 * Pure helpers for the records workspace view (open_workspace, app_query_records, app_list_tables):
 * curated tables, list presets, query building, input validation and paging. No network access here,
 * so every rule is unit-testable. All ServiceNow calls still go through the normal client.
 */

export const WS_TABLE_RE = /^[a-z0-9_]{1,80}$/i;
export const WS_SYS_ID_RE = /^[0-9a-f]{32}$/i;
const FIELD_RE = /^[a-z0-9_]{1,80}(\.[a-z0-9_]{1,80}){0,2}$/i;

export const WS_DEFAULT_LIMIT = 25;
export const WS_MAX_LIMIT = 100;
export const WS_MAX_OFFSET = 10000;

export interface CuratedTable {
  name: string;
  label: string;
  /** Extends task, so the task presets (priority, assignment, SLA) apply. */
  task: boolean;
}

/** Tables offered in the workspace picker before the user searches for any other table. */
export const CURATED_TABLES: CuratedTable[] = [
  { name: 'incident', label: 'Incident', task: true },
  { name: 'change_request', label: 'Change request', task: true },
  { name: 'problem', label: 'Problem', task: true },
  { name: 'sc_req_item', label: 'Requested item', task: true },
  { name: 'sc_task', label: 'Catalog task', task: true },
  { name: 'wm_order', label: 'Work order', task: true },
  { name: 'wm_task', label: 'Work order task', task: true },
  { name: 'alm_asset', label: 'Asset', task: false },
  { name: 'cmdb_ci', label: 'Configuration item', task: false },
  { name: 'kb_knowledge', label: 'Knowledge article', task: false },
  { name: 'sys_user', label: 'User', task: false },
];

export type WsPreset = 'all' | 'active' | 'p1p2' | 'unassigned' | 'mine' | 'breaching';

export const WS_PRESET_LABELS: Record<WsPreset, string> = {
  all: 'All',
  active: 'Active',
  p1p2: 'P1 / P2',
  unassigned: 'Unassigned',
  mine: 'Assigned to me',
  breaching: 'Breaching SLA soon',
};

/** SLA percentage at or above which an active, not yet breached SLA counts as "breaching soon". */
export const WS_BREACH_THRESHOLD = 75;

/** Presets that make sense for a table: the task ones only on task tables, "active" only where the field exists. */
export function presetsFor(isTask: boolean, hasActive: boolean): WsPreset[] {
  const out: WsPreset[] = ['all'];
  if (isTask || hasActive) out.push('active');
  if (isTask) out.push('p1p2', 'unassigned', 'mine', 'breaching');
  return out;
}

/**
 * The encoded query for a preset, or '' for none. "breaching" needs a task_sla lookup first, so the
 * caller passes the matching task sys_ids in (an empty list matches nothing).
 */
export function presetQuery(preset: WsPreset, breachingIds?: string[]): string {
  switch (preset) {
    case 'active': return 'active=true';
    case 'p1p2': return 'active=true^priorityIN1,2';
    case 'unassigned': return 'active=true^assigned_toISEMPTY';
    case 'mine': return 'active=true^assigned_to=javascript:gs.getUserID()';
    case 'breaching': {
      const ids = (breachingIds || []).filter((id) => WS_SYS_ID_RE.test(id));
      return ids.length ? `sys_idIN${ids.join(',')}` : 'sys_id=-1';
    }
    default: return '';
  }
}

export function parsePreset(v: unknown): WsPreset {
  const s = String(v ?? '').trim().toLowerCase();
  return (Object.keys(WS_PRESET_LABELS) as WsPreset[]).includes(s as WsPreset) ? (s as WsPreset) : 'all';
}

/** Free text from the search box: strip characters that would change the meaning of an encoded query. */
export function sanitizeSearch(s: unknown): string {
  return String(s ?? '').replace(/[\^\n\r@]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

/** An extra encoded query from the model or view: no line breaks, bounded length. javascript: is checked by the client. */
export function sanitizeBaseQuery(q: unknown): string {
  const s = String(q ?? '').replace(/[\n\r]/g, '').trim();
  return s.slice(0, 1000);
}

export function isValidTable(t: unknown): t is string {
  return typeof t === 'string' && WS_TABLE_RE.test(t);
}

export function isValidSysId(id: unknown): id is string {
  return typeof id === 'string' && WS_SYS_ID_RE.test(id);
}

/** Field names from the caller, kept only when they look like (dot-walked) field names. */
export function sanitizeFields(fields: unknown, max = 12): string[] {
  const list = Array.isArray(fields) ? fields : typeof fields === 'string' ? fields.split(',') : [];
  const out: string[] = [];
  for (const f of list) {
    const s = String(f).trim();
    if (FIELD_RE.test(s) && !out.includes(s)) out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

/** Sort as "field" or "-field" (descending). Defaults to most recently updated first. */
export function parseOrder(order: unknown): string {
  const s = String(order ?? '').trim();
  const field = s.replace(/^-/, '');
  if (!s || !FIELD_RE.test(field)) return '-sys_updated_on';
  return s.startsWith('-') ? `-${field}` : field;
}

export function clampPaging(limit: unknown, offset: unknown): { limit: number; offset: number } {
  const l = Math.floor(Number(limit));
  const o = Math.floor(Number(offset));
  return {
    limit: Number.isFinite(l) && l > 0 ? Math.min(l, WS_MAX_LIMIT) : WS_DEFAULT_LIMIT,
    offset: Number.isFinite(o) && o > 0 ? Math.min(o, WS_MAX_OFFSET) : 0,
  };
}

/** Default list columns per table; anything else shows its display field and last update. */
export function defaultColumns(table: string, isTask: boolean, displayField: string): string[] {
  switch (table) {
    case 'sc_req_item': return ['number', 'cat_item', 'requested_for', 'state', 'assigned_to', 'sys_updated_on'];
    case 'wm_order': return ['number', 'short_description', 'priority', 'state', 'location', 'sys_updated_on'];
    case 'wm_task': return ['number', 'short_description', 'state', 'assigned_to', 'location', 'sys_updated_on'];
    case 'alm_asset': return ['display_name', 'model_category', 'install_status', 'assigned_to', 'location', 'sys_updated_on'];
    case 'cmdb_ci': return ['name', 'sys_class_name', 'operational_status', 'support_group', 'sys_updated_on'];
    case 'kb_knowledge': return ['number', 'short_description', 'kb_knowledge_base', 'workflow_state', 'sys_updated_on'];
    case 'sys_user': return ['user_name', 'name', 'email', 'department', 'active'];
    default:
      if (isTask) return ['number', 'short_description', 'priority', 'state', 'assigned_to', 'sys_updated_on'];
      return [...new Set([displayField || 'sys_id', 'sys_updated_on'])];
  }
}

/** Search clause: number or short description on task tables, the display field elsewhere. */
export function searchQuery(term: string, isTask: boolean, displayField: string): string {
  if (!term) return '';
  if (WS_SYS_ID_RE.test(term)) return `sys_id=${term}`;
  if (isTask) return `numberLIKE${term}^ORshort_descriptionLIKE${term}`;
  return `${displayField || 'sys_id'}LIKE${term}`;
}

/** Join non-empty encoded query parts. A search with ^OR is kept last so its OR only binds to itself. */
export function joinQuery(...parts: string[]): string {
  return parts.filter(Boolean).join('^');
}
