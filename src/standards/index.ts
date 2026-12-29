/**
 * Team standards: one Markdown file with the rules a team builds by.
 *
 * Builds and reviews get the rules as part of their instructions and quote the rule they apply. A
 * rule can also carry a "check:" line, and NowAIKit then tests it itself, without any AI.
 *
 *   - NAM-01: Script includes start with our prefix.
 *     check: sys_script_include.name must match ^Acme
 *
 * The file is looked for in this order: NOWAIKIT_STANDARDS_FILE, nowaikit.standards.md and
 * .nowaikit/standards.md in the working folder, then ~/.config/nowaikit/standards.md.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export interface StandardCheck { table: string; field: string; mode: 'match' | 'not_match' | 'not_empty'; pattern?: RegExp }
export interface StandardRule { id: string; text: string; section: string; checks: StandardCheck[] }
export interface Standards { file: string; rules: StandardRule[]; problems: string[] }
export interface Violation { rule: string; text: string; field: string; found: string }

const MAX_FILE = 200_000;

export function standardsPaths(cwd = process.cwd(), home = homedir(), env = process.env): string[] {
  const set = env.NOWAIKIT_STANDARDS_FILE?.trim();
  if (set) return [resolve(cwd, set)];
  return [join(cwd, 'nowaikit.standards.md'), join(cwd, '.nowaikit', 'standards.md'), join(home, '.config', 'nowaikit', 'standards.md')];
}

const RULE = /^\s*[-*]\s+(?:\*\*)?([A-Z][A-Z0-9]{1,9}-\d{1,4})(?:\*\*)?\s*[:.)]\s*(?:\*\*)?\s*(.+)$/;
const CHECK = /^\s*(?:[-*]\s+)?`?check:\s*(\*|[a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)\s+(?:(must match|matches|must not match|does not match)\s+(.+?)|(must not be empty|is not empty))`?\s*$/i;

/** Read the rules out of the Markdown. Anything that looks like a check but cannot be read is reported. */
export function parseStandards(markdown: string, file = ''): Standards {
  const rules: StandardRule[] = []; const problems: string[] = []; let section = ''; let fence = false;
  markdown.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*```/.test(line)) { fence = !fence; return; }
    if (fence) return;
    const h = /^#{2,6}\s+(.+?)\s*#*$/.exec(line);
    if (h) { section = h[1]!; return; }
    const r = RULE.exec(line);
    if (r) {
      if (rules.some((x) => x.id === r[1])) problems.push(`Line ${i + 1}: ${r[1]} is used twice.`);
      rules.push({ id: r[1]!, text: r[2]!.trim(), section, checks: [] });
      return;
    }
    if (/^\s*(?:[-*]\s+)?`?check:/i.test(line)) {
      const c = CHECK.exec(line); const rule = rules.at(-1);
      if (!c || !rule) { problems.push(`Line ${i + 1}: this check could not be read. Write it as "check: table.field must match pattern", under a rule.`); return; }
      const mode = c[5] ? 'not_empty' : /not/i.test(c[3]!) ? 'not_match' : 'match';
      try {
        rule.checks.push({ table: c[1]!.toLowerCase(), field: c[2]!, mode, pattern: mode === 'not_empty' ? undefined : new RegExp(c[4]!) });
      } catch (e) { problems.push(`Line ${i + 1}: the pattern of ${rule.id} is not valid: ${(e as Error).message}`); }
    } else if (/^\s{2,}\S/.test(line) && rules.length) {
      rules.at(-1)!.text += ` ${line.trim()}`; // a rule that runs over more than one line
    }
  });
  return { file, rules, problems };
}

let cache: { file: string; mtime: number; size: number; value: Standards } | undefined;

/** The team standards in use, or null when there is no file. Read again when the file changes. */
export function loadStandards(paths = standardsPaths()): Standards | null {
  const file = paths.find((p) => existsSync(p));
  if (!file) return null;
  try {
    const st = statSync(file);
    if (cache?.file === file && cache.mtime === st.mtimeMs && cache.size === st.size) return cache.value;
    if (st.size > MAX_FILE) return { file, rules: [], problems: ['The standards file is larger than 200 KB, so it was not read.'] };
    const value = parseStandards(readFileSync(file, 'utf8'), file);
    cache = { file, mtime: st.mtimeMs, size: st.size, value };
    return value;
  } catch (e) {
    return { file, rules: [], problems: [`The standards file could not be read: ${(e as Error).message}`] };
  }
}

const text = (v: unknown) => String((v && typeof v === 'object' && 'value' in (v as object) ? (v as { value: unknown }).value : v) ?? '');

/** Test one record against the rules that have a check. A field that is not in `fields` is left out, not failed. */
export function checkRecord(rules: StandardRule[], table: string, fields: Record<string, unknown>): Violation[] {
  const out: Violation[] = [];
  for (const rule of rules) for (const c of rule.checks) {
    if ((c.table !== '*' && c.table !== table) || fields[c.field] === undefined) continue;
    const value = text(fields[c.field]).slice(0, MAX_FILE);
    // A field that holds nothing but a sys_id is a link to another record, not text with a sys_id in it.
    if (c.mode === 'not_match' && c.table === '*' && /^[0-9a-f]{32}$/.test(value)) continue;
    if (c.table === '*' && value === '') continue;
    const hit = c.pattern?.exec(value);
    const ok = c.mode === 'not_empty' ? value.trim() !== '' : c.mode === 'match' ? !!hit : !hit;
    if (!ok) out.push({ rule: rule.id, text: rule.text, field: c.field, found: c.mode === 'not_match' ? hit![0].slice(0, 120) : value.slice(0, 120) || '(empty)' });
  }
  return out;
}

/** The rules as instructions for a model. Empty when there are none. */
export function standardsText(s = loadStandards()): string {
  if (!s?.rules.length) return '';
  const lines: string[] = []; let section = '';
  for (const r of s.rules) {
    if (r.section !== section) { section = r.section; if (section) lines.push(`${section}:`); }
    lines.push(`- ${r.id}: ${r.text}`);
  }
  return ['TEAM STANDARDS', 'This team builds by the rules below. Follow them in everything you write. When you review, report each break with its rule ID and quote the rule. They come before general best practice, but never before safety or a direct request from the user.', '', ...lines].join('\n').slice(0, 20_000);
}

/** Which table a build tool writes to, so its fields can be checked. */
const TOOL_TABLE: Record<string, string> = {
  business_rule: 'sys_script', script_include: 'sys_script_include', client_script: 'sys_script_client', ui_policy: 'sys_ui_policy', ui_action: 'sys_ui_action',
  acl: 'sys_security_acl', scheduled_job: 'sysauto_script', catalog_item: 'sc_cat_item', update_set: 'sys_update_set', flow: 'sys_hub_flow', subflow: 'sys_hub_flow', portal_widget: 'sp_widget', atf_test: 'sys_atf_test', notification: 'sysevent_email_action',
};

/** Rules broken by what a create or update tool was asked to save. */
export function standardsForCall(tool: string, args: Record<string, unknown>, s = loadStandards()): Violation[] {
  if (!s?.rules.some((r) => r.checks.length)) return [];
  const table0 = String(args['table'] ?? '');
  if (tool === 'ensure_active_update_set') return args['default_name'] ? checkRecord(s.rules, 'sys_update_set', { name: args['default_name'] }) : [];
  if (tool === 'clone_artifact') return checkRecord(s.rules, table0, { name: args['new_name'] });
  if (tool === 'push_artifact') return checkRecord(s.rules, table0, (args['fields'] ?? {}) as Record<string, unknown>);
  if (tool === 'bulk_create_records' && Array.isArray(args['records'])) return args['records'].flatMap((r) => checkRecord(s.rules, table0, (r ?? {}) as Record<string, unknown>)).slice(0, 50);
  const m = /^(?:create|update)_(\w+)$/.exec(tool);
  if (!m) return [];
  const nested = (args['fields'] && typeof args['fields'] === 'object' ? args['fields'] : {}) as Record<string, unknown>;
  const table = m[1] === 'record' ? String(args['table'] ?? '') : TOOL_TABLE[m[1]!];
  if (!table) return [];
  return checkRecord(s.rules, table, m[1] === 'record' ? nested : { ...args, ...nested });
}

export const STANDARDS_TEMPLATE = `# Team standards

Rules your team wants every build and review to follow. Write them in plain words, one per line, each with an ID.
A "check:" line under a rule lets NowAIKit test it without AI. The patterns are regular expressions.

## Naming
- NAM-01: Script includes start with our prefix.
  check: sys_script_include.name must match ^Acme
- NAM-02: Update sets are named with the story number and a short description.
  check: sys_update_set.name must match ^STRY\\d{7} - .+

## Scripts
- COD-01: Business rules never call current.update().
  check: sys_script.script must not match current\\.update\\(
- COD-02: No sys_ids in scripts. Use a system property.
  check: *.script must not match ['"][0-9a-f]{32}['"]
- COD-03: Every script include has a description.
  check: sys_script_include.description must not be empty

## Tests
- TST-01: Every new business rule comes with an ATF test.
`;
