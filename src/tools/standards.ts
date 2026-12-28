/** Team standards as tools: read the rules, and test a record or a whole update set against them. Read-only. */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { sid, tbl } from '../utils/query.js';
import { checkRecord, loadStandards, type Standards, type Violation } from '../standards/index.js';

const val = (v: any): string => String((v && typeof v === 'object' && 'value' in v ? v.value : v) ?? '');

export function getStandardsToolDefinitions() {
  return [
    {
      name: 'get_team_standards',
      description: 'Read the naming and coding rules this team builds by, from their standards file. Call it before you create or review scripts, flows, catalog items or update sets, and quote the rule ID when a rule applies. Says how to add a file when there is none. Read-only.',
      inputSchema: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'check_team_standards',
      description: 'Test one record, or everything in an update set, against the team standards and list each broken rule with what was found. Only rules with a "check:" line are tested here, the others are returned for you to judge. For general best practice use validate_artifact. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          update_set_id: { type: 'string', description: 'sys_id of an update set: checks every record in it' },
          table: { type: 'string', description: 'Table of a single record, for example sys_script_include' },
          sys_id: { type: 'string', description: 'sys_id of that record' },
        },
        required: [],
      },
    },
  ];
}

const HOW = 'There is no standards file yet. Run "nowaikit standards init" to start one, or put the rules in nowaikit.standards.md in the project folder. NOWAIKIT_STANDARDS_FILE can point somewhere else.';

function need(): Standards {
  const s = loadStandards();
  if (!s) throw new ServiceNowError(HOW, 'NO_STANDARDS');
  if (!s.rules.length) throw new ServiceNowError(`No rules were found in the standards file. ${s.problems.join(' ') || 'A rule looks like "- NAM-01: Script includes start with our prefix."'}`, 'NO_STANDARDS');
  return s;
}

const PAGE = 1000;
const MAX_CHANGES = 10_000;
const GROUP = 50;

export async function checkUpdateSet(client: ServiceNowClient, id: string, s: Standards) {
  const set: any = await client.getRecord('sys_update_set', sid(id, 'update_set_id'));
  if (!val(set?.sys_id)) throw new ServiceNowError('That update set was not found on this instance.', 'NOT_FOUND');
  const found: Array<{ table: string; name: string; url?: string; broken: Violation[] }> = [];
  const own = checkRecord(s.rules, 'sys_update_set', set);
  if (own.length) found.push({ table: 'sys_update_set', name: val(set.name), url: client.recordUrl('sys_update_set', id), broken: own });
  const byTable = new Map<string, Set<string>>();
  let more = false;
  for (let offset = 0; ; offset += PAGE) {
    more = offset >= MAX_CHANGES;
    if (more) break;
    const page = await client.queryRecords({ table: 'sys_update_xml', query: `update_set=${id}^action!=DELETE^ORDERBYsys_id`, fields: 'name', limit: PAGE, offset });
    for (const r of page.records as any[]) {
      const m = /^([a-z][a-z0-9_]*)_([0-9a-f]{32})$/.exec(val(r.name));
      if (m) byTable.set(m[1]!, (byTable.get(m[1]!) ?? new Set()).add(m[2]!));
    }
    if (page.records.length < PAGE) break;
  }
  const tables = new Set(s.rules.flatMap((r) => r.checks.map((c) => c.table)));
  const notes: string[] = []; let checked = 1; let gone = 0;
  // Small groups: a long list of ids does not fit in one request.
  const groups = [...byTable].filter(([t]) => tables.has('*') || tables.has(t)).flatMap(([t, ids]) => {
    const all = [...ids];
    return Array.from({ length: Math.ceil(all.length / GROUP) }, (_, i) => ({ t, ids: all.slice(i * GROUP, (i + 1) * GROUP) }));
  });
  const unread = new Map<string, number>();
  for (let i = 0; i < groups.length; i += 5) {
    await Promise.all(groups.slice(i, i + 5).map(async ({ t, ids }) => {
      try {
        const recs = await client.queryRecords({ table: t, query: `sys_idIN${ids.join(',')}`, limit: ids.length });
        gone += ids.length - recs.records.length;
        for (const r of recs.records as any[]) {
          checked++;
          const broken = checkRecord(s.rules, t, r);
          if (broken.length) found.push({ table: t, name: val(r.name) || val(r.sys_name) || val(r.sys_id), url: client.recordUrl(t, val(r.sys_id)), broken });
        }
      } catch { unread.set(t, (unread.get(t) ?? 0) + ids.length); }
    }));
  }
  for (const [t, n] of unread) notes.push(`${t} could not be read, so ${n} record${n === 1 ? ' was' : 's were'} not checked.`);
  if (gone) notes.push(`${gone} record${gone === 1 ? ' is' : 's are'} in the update set but could not be found: deleted since, or not visible to this login.`);
  return { update_set: val(set.name), records_checked: checked, found, notes, more };
}

export async function executeStandardsToolCall(client: ServiceNowClient, name: string, args: Record<string, any>): Promise<any> {
  if (name === 'get_team_standards') {
    const s = loadStandards();
    if (!s) return { found: false, note: HOW };
    return { found: true, count: s.rules.length, rules: s.rules.map((r) => ({ id: r.id, rule: r.text, section: r.section || undefined, tested_automatically: r.checks.length > 0 })), ...(s.problems.length ? { problems_in_file: s.problems } : {}) };
  }
  if (name !== 'check_team_standards') return null;
  const s = need();
  const judge = s.rules.filter((r) => !r.checks.length).map((r) => ({ id: r.id, rule: r.text }));
  const wrap = (found: Array<{ broken: Violation[] }>, extra: Record<string, unknown>) => ({
    ...extra, result: found.length ? 'rules broken' : 'all tested rules are met', broken_rules: found.reduce((n, f) => n + f.broken.length, 0), records: found,
    ...(judge.length ? { judge_yourself: judge } : {}), ...(s.problems.length ? { problems_in_file: s.problems } : {}),
  });
  if (args.update_set_id) {
    const { found, notes, more, ...rest } = await checkUpdateSet(client, String(args.update_set_id), s);
    return wrap(found, { ...rest, ...(notes.length ? { notes } : {}), ...(more ? { note: `Only the first ${MAX_CHANGES} changes were checked.` } : {}) });
  }
  if (!args.table || !args.sys_id) throw new ServiceNowError('Give update_set_id, or table and sys_id.', 'INVALID_REQUEST');
  const table = tbl(args.table); const rec: any = await client.getRecord(table, sid(args.sys_id));
  const broken = checkRecord(s.rules, table, rec);
  return wrap(broken.length ? [{ table, name: val(rec.name), url: client.recordUrl(table, val(rec.sys_id)), broken } as any] : [], { table, name: val(rec.name) });
}
