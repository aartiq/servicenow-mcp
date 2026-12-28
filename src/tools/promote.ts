/**
 * Promote an update set: retrieve it on the target instance, preview it, explain every preview
 * problem, then commit. Back out undoes a commit.
 *
 * Every step uses ServiceNow's own CI/CD API and the target's own Update Source. Update set rows
 * cannot be written through the Table API (ServiceNow's access rules refuse it, also for admins), so
 * there is no copy-it-across shortcut here on purpose. The same goes for preview problems: ServiceNow keeps
 * the decision field for its own Accept and Skip buttons, so a person clicks those and the link is returned.
 *
 * All tools run on the target instance (the one receiving the change).
 *
 * Tier 0 (Read):   list_retrieved_update_sets, get_update_set_preview
 * Tier 3 (Script): retrieve_update_set, preview_retrieved_update_set,
 *                  commit_retrieved_update_set, back_out_update_set
 *
 * Tables: sys_remote_update_set, sys_update_preview_problem, sys_update_set_source, sys_update_set
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { and, qv, sid } from '../utils/query.js';
import { requireScripting } from '../utils/permissions.js';
import { countRecords, more, inQueries } from '../utils/counts.js';

const val = (v: any): string => String((v && typeof v === 'object' && 'value' in v ? v.value : v) ?? '');
const disp = (v: any): string => String((v && typeof v === 'object' ? v.display_value ?? v.value : v) ?? '');
const low = (v: any) => val(v).trim().toLowerCase();
const unwrap = (body: any) => (body && typeof body === 'object' && 'result' in body ? body.result : body);

const STATUS: Record<string, string> = { '0': 'pending', '1': 'running', '2': 'successful', '3': 'failed', '4': 'canceled' };
const FINAL = new Set(['successful', 'failed', 'canceled']);

export function getPromoteToolDefinitions() {
  const remote = { type: 'string', description: 'sys_id of the retrieved update set (sys_remote_update_set) on this instance' };
  const wait = { type: 'number', description: 'Seconds to wait for ServiceNow to finish (default 90, max 600)' };
  return [
    {
      name: 'list_retrieved_update_sets',
      description: 'List update sets that were retrieved from another instance and are waiting on this one (sys_remote_update_set), with their state (loaded, previewed, committed), application, source and number of open preview problems. Start here to see what is ready to promote. For update sets made on this instance use list_update_sets. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          state: { type: 'string', enum: ['loaded', 'previewed', 'committed', 'waiting', 'all'], description: 'Which ones to show. "waiting" (default) is loaded and previewed: everything not committed yet.' },
          name: { type: 'string', description: 'Only update sets whose name contains this text' },
          limit: { type: 'number', description: 'Max results (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'retrieve_update_set',
      description: 'Bring a completed update set from another instance onto this one, using the Update Source already set up here. It is loaded for preview and nothing is applied yet. Run it on the target instance. If there is no Update Source the answer says how to add one. Next step: preview_retrieved_update_set. **[Scripting]**',
      inputSchema: {
        type: 'object',
        properties: {
          update_set_id: { type: 'string', description: 'sys_id of the update set on the source instance (from list_update_sets run there)' },
          update_source: { type: 'string', description: 'Name or sys_id of the Update Source on this instance. Not needed when there is only one.' },
          auto_preview: { type: 'boolean', description: 'Preview it as soon as it arrives (default true)' },
          wait_seconds: wait,
        },
        required: ['update_set_id'],
      },
    },
    {
      name: 'preview_retrieved_update_set',
      description: 'Preview a retrieved update set on this instance and return every problem in plain words, with the suggested decision and the reason. Nothing is applied. A person settles each open problem in ServiceNow, on the link returned with it. Then use commit_retrieved_update_set. **[Scripting]**',
      inputSchema: { type: 'object', properties: { remote_update_set_id: remote, wait_seconds: wait }, required: ['remote_update_set_id'] },
    },
    {
      name: 'get_update_set_preview',
      description: 'Read the preview result of a retrieved update set: its state, what it changes by type, and each preview problem explained in plain words with the choices ServiceNow allows and a suggested one. Does not run a new preview. Read-only.',
      inputSchema: { type: 'object', properties: { remote_update_set_id: remote, include_resolved: { type: 'boolean', description: 'Also list problems that already have a decision (default false)' }, limit: { type: 'number', description: 'Max problems to return (default 50)' } }, required: ['remote_update_set_id'] },
    },
    {
      name: 'commit_retrieved_update_set',
      description: 'Commit a previewed update set, which applies its changes to this instance. Refused while it has not been previewed or a problem is still open. Ask the user for a clear yes first, and name the instance and the update set. back_out_update_set undoes it. **[Scripting]**',
      inputSchema: { type: 'object', properties: { remote_update_set_id: remote, wait_seconds: wait }, required: ['remote_update_set_id'] },
    },
    {
      name: 'back_out_update_set',
      description: 'Undo a committed update set on this instance through the ServiceNow CI/CD API. Records go back to the version before the commit, and records it created are removed. Pass the local update set the commit created (commit_retrieved_update_set returns it). Ask the user first. **[Scripting]**',
      inputSchema: {
        type: 'object',
        properties: {
          update_set_id: { type: 'string', description: 'sys_id of the committed local update set (sys_update_set)' },
          rollback_installs: { type: 'boolean', description: 'Also roll back a batch install that came with it (default true)' },
          wait_seconds: wait,
        },
        required: ['update_set_id'],
      },
    },
  ];
}

/** ServiceNow calls a preview that found problems "failed", although the preview itself worked. */
export function previewStatus<T extends { status?: string; message?: string }>(done: T): T {
  return done.status === 'failed' && /preview problems/i.test(String(done.message ?? '')) ? { ...done, status: 'has_problems' } : done;
}

/** What a preview problem means, and the usual right answer. Exported for the tests. */
export function explainProblem(p: { description?: string; type?: string; available_actions?: string; missing_item_table?: string; missing_item?: string }): {
  meaning: string; suggestion: 'accept' | 'skip' | 'fix first'; why: string; can_accept: boolean;
} {
  const d = String(p.description ?? '');
  const can_accept = /accept remote update/i.test(String(p.available_actions ?? ''));
  const pick = (meaning: string, suggestion: 'accept' | 'skip' | 'fix first', why: string) =>
    (suggestion === 'accept' && !can_accept
      ? { meaning, suggestion: 'fix first' as const, why: `${why} ServiceNow does not offer "accept" for this one, so it has to be fixed or skipped.`, can_accept }
      : { meaning, suggestion, why, can_accept });
  if (/another uncommitted update set/i.test(d)) {
    return pick('This change needs a record that is in another update set, which is retrieved here but not committed yet.', 'fix first', 'Commit the other update set first, then preview this one again.');
  }
  if (/scope id .* different|different than update set scope/i.test(d)) {
    return pick('The update set contains a change from a different application than the one it belongs to.', 'fix first', 'Move the change to an update set in its own application on the source instance, then retrieve again.');
  }
  if (/could not find a table field/i.test(d)) {
    return pick('This change uses a field that does not exist on this instance.', 'fix first', 'Promote the update set that creates the field first. If you skip it, the form, list or rule arrives without that field.');
  }
  if (/could not find a record/i.test(d)) {
    return pick(`This change points at a record${p.missing_item_table ? ` in ${p.missing_item_table}` : ''} that does not exist on this instance.`, 'fix first', 'Bring the missing record over first, then preview again. Skip it only if nobody needs this change here.');
  }
  if (/found a local update that is newer|newer than this one/i.test(d)) {
    return pick('Somebody changed the same record here more recently than the version in this update set.', 'fix first', 'Compare the two versions before you decide. Accepting replaces the newer local version.');
  }
  if (/found a collision|collision/i.test(d)) {
    return pick('The same record was changed on both instances.', 'fix first', 'Compare the two versions before you decide. Accepting replaces the local one.');
  }
  if (/delet/i.test(d)) {
    return pick('This change deletes something, or works on something that was already deleted here.', 'fix first', 'Check that nobody on this instance still uses the record.');
  }
  return pick('ServiceNow flagged this change during the preview.', 'fix first', 'Read the original message and open the record before you decide.');
}

function secs(v: unknown): number {
  const n = Number(v);
  return Math.min(Math.max(Number.isFinite(n) && n > 0 ? n : 90, 1), 600);
}

/** The CI/CD API answers with a progress id. Follow it to the end, or say how to check later. */
export async function followProgress(client: ServiceNowClient, started: any, waitSeconds: number, pollMs = 2000): Promise<{ status: string; message?: string; error?: string; progress_id?: string }> {
  let p = unwrap(started);
  const id = String(p?.links?.progress?.id ?? '');
  const read = () => ({
    status: STATUS[String(p?.status)] ?? (String(p?.status_label ?? '').toLowerCase() || 'unknown'),
    message: p?.status_message || p?.status_detail || undefined,
    error: p?.error || undefined,
    progress_id: id || undefined,
  });
  const deadline = Date.now() + waitSeconds * 1000;
  while (id && !FINAL.has(read().status) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs));
    p = unwrap(await client.apiRequest('GET', `/api/sn_cicd/progress/${encodeURIComponent(id)}`));
  }
  return read();
}

async function start(client: ServiceNowClient, path: string, what: string, body: unknown = {}): Promise<any> {
  try {
    return await client.apiRequest('POST', path, body);
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).split('\n')[0];
    throw new ServiceNowError(
      `Could not ${what} through the ServiceNow CI/CD API: ${msg}. The account needs the sn_cicd.sys_ci_automation role (or admin) on this instance, and the CI/CD plugin (com.glide.continuousdelivery) must be active.`,
      'CICD_CALL_FAILED');
  }
}

async function getRemote(client: ServiceNowClient, id: unknown): Promise<any> {
  const rec: any = await client.getRecord('sys_remote_update_set', sid(id, 'remote_update_set_id'));
  if (!rec || !val(rec.sys_id)) throw new ServiceNowError('That retrieved update set was not found on this instance. Use list_retrieved_update_sets.', 'NOT_FOUND');
  return rec;
}

const OPEN = 'statusISEMPTY';

async function openProblems(client: ServiceNowClient, id: string): Promise<number> {
  return countRecords(client, 'sys_update_preview_problem', and(`remote_update_set=${id}`, OPEN));
}

async function readPreview(client: ServiceNowClient, id: string, includeResolved = false, limit = 50) {
  const rec = await getRemote(client, id);
  let changesNote: string | undefined;
  const [open, problems, types] = await Promise.all([
    openProblems(client, id),
    client.queryRecords({
      table: 'sys_update_preview_problem', query: and(`remote_update_set=${id}`, !includeResolved && OPEN, 'ORDERBYtype'),
      fields: 'sys_id,type,status,description,available_actions,missing_item,missing_item_table,remote_update', limit: Math.min(Math.max(Number(limit) || 50, 1), 500), displayValue: 'all',
    }),
    client.runStats('sys_update_xml', { query: `remote_update_set=${id}`, groupBy: 'type' })
      .catch((err: unknown) => { changesNote = `The changes in this update set could not be counted: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}`; return []; }),
  ]);
  const changes = types.map((r: any) => ({ type: String(r.groupby_fields?.[0]?.value ?? '') || '(other)', count: Number(r.stats?.count ?? 0) })).sort((a: any, b: any) => b.count - a.count);
  const state = low(rec.state);
  const total = changes.reduce((n: number, c: any) => n + c.count, 0);
  return {
    update_set: { sys_id: id, name: val(rec.name), state, application: disp(rec.application_name), description: val(rec.description) || undefined, url: client.recordUrl('sys_remote_update_set', id) },
    changes_total: changesNote ? null : total,
    ...(changesNote ? { changes_note: changesNote } : {}),
    changes_by_type: changes.slice(0, 20),
    open_problems: open,
    problems: problems.records.map((p: any) => {
      const plain = { description: val(p.description), type: low(p.type), available_actions: disp(p.available_actions), missing_item: val(p.missing_item), missing_item_table: val(p.missing_item_table) };
      const e = explainProblem(plain);
      return {
        problem_id: val(p.sys_id), type: plain.type, change: disp(p.remote_update), meaning: e.meaning, suggestion: e.suggestion, why: e.why,
        choices: e.can_accept ? ['accept', 'skip'] : ['skip'], servicenow_message: plain.description,
        missing: plain.missing_item_table && plain.missing_item ? { table: plain.missing_item_table, sys_id: plain.missing_item } : undefined,
        decision: val(p.status) || undefined, url: client.recordUrl('sys_update_preview_problem', val(p.sys_id)),
      };
    }),
    ready_to_commit: state === 'previewed' && open === 0 && total > 0,
    next_step: state === 'committed' ? 'Already committed. Nothing to do.'
      : state !== 'previewed' ? 'Run preview_retrieved_update_set.'
        : open ? `Go through the ${open} open problem${open === 1 ? '' : 's'} with the user. ServiceNow only takes the decision from a person: open the url of each problem and click "Accept remote update" or "Skip remote update". Then call get_update_set_preview again.`
          : changesNote ? `${changesNote}. Check the update set in ServiceNow before committing it.`
          : !total ? 'This update set has no changes in it, so there is nothing to commit.'
            : 'No open problems. Ask the user for a clear yes, then commit_retrieved_update_set.',
  };
}

export async function executePromoteToolCall(client: ServiceNowClient, name: string, args: Record<string, any>): Promise<any> {
  switch (name) {
    case 'list_retrieved_update_sets': {
      const state = String(args.state ?? 'waiting');
      const stateQ = state === 'all' ? '' : state === 'waiting' ? 'stateINloaded,previewed' : `state=${qv(state, 'state')}`;
      const limit = Math.min(Math.max(Number(args.limit) || 25, 1), 200);
      const resp = await client.queryRecords({
        table: 'sys_remote_update_set', query: and(stateQ, args.name && `nameLIKE${qv(args.name, 'name')}`, 'ORDERBYDESCsys_created_on'),
        fields: 'sys_id,name,state,application_name,update_source,parent,sys_created_on,commit_date', limit, displayValue: 'all',
      });
      const ids = resp.records.map((r: any) => val(r.sys_id));
      const counts = new Map<string, number>();
      let countsNote: string | undefined;
      if (ids.length) {
        const rows = await Promise.all(inQueries('remote_update_set', ids, OPEN).map((query) => client.runStats('sys_update_preview_problem', { query, groupBy: 'remote_update_set' })))
          .then((parts) => parts.flat())
          .catch((err: unknown) => { countsNote = `Open problems could not be counted: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}`; return []; });
        for (const r of rows) counts.set(String(r.groupby_fields?.[0]?.value ?? ''), Number(r.stats?.count ?? 0));
      }
      return {
        count: resp.records.length, ...more(resp), ...(countsNote ? { note: countsNote } : {}),
        update_sets: resp.records.map((r: any) => ({
          remote_update_set_id: val(r.sys_id), name: val(r.name), state: low(r.state), application: disp(r.application_name),
          source: disp(r.update_source) || 'imported from a file', part_of_batch: disp(r.parent) || undefined,
          open_problems: countsNote ? null : counts.get(val(r.sys_id)) ?? 0, retrieved: val(r.sys_created_on), committed: val(r.commit_date) || undefined,
          url: client.recordUrl('sys_remote_update_set', val(r.sys_id)),
        })),
      };
    }

    case 'get_update_set_preview':
      return readPreview(client, sid(args.remote_update_set_id, 'remote_update_set_id'), args.include_resolved === true, args.limit);

    case 'retrieve_update_set': {
      requireScripting();
      const id = sid(args.update_set_id, 'update_set_id');
      const existing = await client.queryRecords({ table: 'sys_remote_update_set', query: `remote_sys_id=${id}^stateINloaded,previewed,committed`, fields: 'sys_id,name,state', limit: 1 });
      if (existing.records.length) {
        const r: any = existing.records[0];
        return { status: 'already_here', remote_update_set_id: val(r.sys_id), name: val(r.name), state: low(r.state), note: 'This update set was retrieved before. Preview or commit the one that is here, or delete it on the instance to retrieve it again.' };
      }
      const wanted = String(args.update_source ?? '').trim();
      const sources = await client.queryRecords({
        table: 'sys_update_set_source', query: and('active=true', wanted && (/^[0-9a-f]{32}$/i.test(wanted) ? `sys_id=${wanted}` : `name=${qv(wanted, 'update_source')}`)),
        fields: 'sys_id,name,url,type', limit: 20,
      });
      if (!sources.records.length) {
        throw new ServiceNowError(
          `${wanted ? `No active Update Source called "${wanted}"` : 'There is no active Update Source'} on this instance, so it cannot fetch update sets from another one yet. An admin adds it once: System Update Sets > Update Sources > New, with the URL and a user of the source instance, then Test Connection. The password is typed in ServiceNow, never here. You can also import the update set as an XML file under Retrieved Update Sets, and continue with preview_retrieved_update_set.`,
          'NO_UPDATE_SOURCE');
      }
      if (sources.records.length > 1) {
        return { status: 'choose_source', note: 'There is more than one Update Source. Call again with update_source.', sources: sources.records.map((s: any) => ({ sys_id: val(s.sys_id), name: val(s.name), type: disp(s.type) })) };
      }
      const src: any = sources.records[0];
      const q = new URLSearchParams({ update_set_id: id, update_source_id: val(src.sys_id), auto_preview: String(args.auto_preview !== false) });
      const done = await followProgress(client, await start(client, `/api/sn_cicd/update_set/retrieve?${q}`, 'retrieve the update set'), secs(args.wait_seconds));
      const found = await client.queryRecords({ table: 'sys_remote_update_set', query: `remote_sys_id=${id}^ORDERBYDESCsys_created_on`, fields: 'sys_id', limit: 1 });
      const rid = val((found.records[0] as any)?.sys_id);
      // A set that was fetched before is not fetched again: ServiceNow answers "0 update sets retrieved ... already exist".
      const here = /already exist/i.test(String(done.message ?? ''));
      return {
        action: here ? 'already_here' : 'retrieved', source: val(src.name), ...previewStatus(done), remote_update_set_id: rid || undefined,
        ...(rid && done.status !== 'running' ? { preview: await readPreview(client, rid) } : {}),
      };
    }

    case 'preview_retrieved_update_set': {
      requireScripting();
      const rec = await getRemote(client, args.remote_update_set_id);
      const id = val(rec.sys_id);
      if (low(rec.state) === 'committed') throw new ServiceNowError(`"${val(rec.name)}" is already committed on this instance.`, 'INVALID_STATE');
      const done = await followProgress(client, await start(client, `/api/sn_cicd/update_set/preview/${id}`, 'preview the update set'), secs(args.wait_seconds));
      return { action: 'previewed', ...previewStatus(done), ...(await readPreview(client, id)) };
    }

    case 'commit_retrieved_update_set': {
      requireScripting();
      const rec = await getRemote(client, args.remote_update_set_id);
      const id = val(rec.sys_id); const state = low(rec.state);
      if (state !== 'previewed') {
        throw new ServiceNowError(state === 'committed' ? `"${val(rec.name)}" is already committed on this instance.` : `"${val(rec.name)}" is ${state || 'not ready'}. Preview it first with preview_retrieved_update_set.`, 'INVALID_STATE');
      }
      const open = await openProblems(client, id);
      if (open) throw new ServiceNowError(`"${val(rec.name)}" still has ${open} open preview problem${open === 1 ? '' : 's'}. See get_update_set_preview for each one, with a link to accept or skip it in ServiceNow. Nothing was committed.`, 'OPEN_PREVIEW_PROBLEMS');
      const done = await followProgress(client, await start(client, `/api/sn_cicd/update_set/commit/${id}`, 'commit the update set'), secs(args.wait_seconds));
      const after: any = await client.getRecord('sys_remote_update_set', id);
      const local = val(after.update_set);
      return {
        action: 'committed', ...done, update_set: val(rec.name), state: low(after.state), local_update_set_id: local || undefined,
        url: client.recordUrl('sys_remote_update_set', id), undo: local ? `back_out_update_set with update_set_id ${local}` : undefined,
      };
    }

    case 'back_out_update_set': {
      requireScripting();
      const id = sid(args.update_set_id, 'update_set_id');
      const us: any = await client.getRecord('sys_update_set', id, 'sys_id,name,state');
      if (!us || !val(us.sys_id)) throw new ServiceNowError('That update set was not found on this instance.', 'NOT_FOUND');
      const q = new URLSearchParams({ update_set_id: id, rollback_installs: String(args.rollback_installs !== false) });
      const done = await followProgress(client, await start(client, `/api/sn_cicd/update_set/back_out?${q}`, 'back out the update set'), secs(args.wait_seconds));
      return { action: 'backed_out', update_set: val(us.name), ...done };
    }

    default:
      return null;
  }
}
