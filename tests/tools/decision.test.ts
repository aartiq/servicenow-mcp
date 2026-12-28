import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { checkCondition, executeDecisionToolCall, toStored } from '../../src/tools/decision.js';
import { ServiceNowError } from '../../src/utils/errors.js';

const id = (c: string) => c.repeat(32);
const T = id('a');
const MULTI = 'sys_decision_multi_result';
type Rec = Record<string, any>;

/** A small ServiceNow: tables of records, and the few GraphQL calls Decision Builder makes. */
function mock(decision: Rec = {}, o: { denyTable?: boolean; dropNames?: boolean; sync?: string } = {}) {
  let n = 0; const next = () => (++n).toString(16).padStart(32, '0');
  const db: Record<string, Rec[]> = {
    sys_decision: [{ sys_id: T, name: 'Approval', description: '', answer_table: MULTI, sys_scope: 'global', active: 'true', enable_publishing: 'false', status: '', delta: '', ...decision }],
    sys_decision_input: [{ sys_id: id('b'), model: T, parent: '', element: 'u_score', label: 'Score', internal_type: 'integer', order: '100' }],
    sys_decision_multi_result_element: [{ sys_id: id('c'), model: T, parent: '', element: 'u_level', label: 'Level', internal_type: 'string', order: '100', max_length: '40' }],
    [MULTI]: [{ sys_id: id('1'), values: { u_level: 'high' } }, { sys_id: id('2'), values: { u_level: 'low' } }],
    sys_decision_question: [
      { sys_id: id('d'), decision_table: T, order: '100', label: 'r1', condition: 'u_score>=50^EQ', answer: id('1'), default_answer: 'false', active: 'true', marked_for_deletion: 'false' },
      { sys_id: id('e'), decision_table: T, order: '200', label: 'r2', condition: 'u_score>=0^EQ', answer: id('2'), default_answer: 'false', active: 'true', marked_for_deletion: 'false' }],
    sys_decision_delta: [], sn_decision_table_decision_condition: [], sys_choice: [],
  };
  const calls: string[] = [];
  const match = (r: Rec, q: string) => q.split('^').filter((p) => p && !p.startsWith('ORDERBY')).every((p) => {
    const m = /^(\w+)(!=|=|IN|LIKE)(.*)$/.exec(p)!; const v = String(r[m[1]!] ?? '');
    return m[2] === '=' ? v === m[3] : m[2] === '!=' ? v !== m[3] : m[2] === 'IN' ? m[3]!.split(',').includes(v) : v.toLowerCase().includes(m[3]!.toLowerCase());
  });
  const find = (t: string, s: string) => db[t]!.find((r) => r.sys_id === s)!;
  const details = (r: Rec) => ({ __typename: 'Details', ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, { value: v }])) });
  const gql = (q: string, v: any): any => {
    const call = /\{(createDecisionAnswerElement|createDecisionInput|createDecisionTable|getOrCreateMultiAnswerRecords|deleteDecisionTable|syncDecisionsFromDelta|deleteObsoleteDecisions)\(/.exec(q)![1]!;
    calls.push(call);
    const add = (t: string, r: Rec) => { const rec = { parent: '', ...r, sys_id: next() }; db[t]!.push(rec); return details(rec); };
    switch (call) {
      case 'createDecisionAnswerElement': return { snDecisionTable: { answerElement: { [call]: add('sys_decision_multi_result_element', v.c) } } };
      case 'createDecisionInput': return { snDtableDesigner: { decisionInput: { [call]: add('sys_decision_input', v.c) } } };
      case 'createDecisionTable': return { snDecisionTable: { decisionTable: { [call]: add('sys_decision_delta', o.dropNames ? { ...v.t, name: '' } : v.t) } } };
      case 'getOrCreateMultiAnswerRecords': {
        const values = Object.fromEntries(v.v[0].answerElementValues.map((x: any) => [x.name, x.value])); const s = next();
        db[MULTI]!.push({ sys_id: s, label: v.v[0].label, values });
        return { snDecisionTable: { decisionAnswer: { [call]: [{ answerSysId: s }] } } };
      }
      case 'deleteDecisionTable':
        db.sys_decision_delta = db.sys_decision_delta!.filter((r) => r.sys_id !== v.id);
        for (const t of ['sys_decision_input', 'sys_decision_multi_result_element']) db[t] = db[t]!.filter((r) => r.model !== v.id);
        return { snDecisionTable: { decisionTable: { [call]: { modified_count: 1 } } } };
      case 'syncDecisionsFromDelta':
        if (!o.sync) for (const r of db.sys_decision_question!) if (r.decision_table === v.draft) r.decision_table = v.id;
        return { snDtableDesigner: { decision: { [call]: o.sync ?? 'Success' } } };
      default:
        db.sys_decision_question = db.sys_decision_question!.filter((r) => r.decision_table !== v.id || r.marked_for_deletion !== 'true');
        return { snDtableDesigner: { decision: { [call]: 'Success' } } };
    }
  };
  return {
    db, calls, find,
    queryRecords: vi.fn(async ({ table, query, fields, limit }: any) => {
      let records = db[table]!.filter((r) => match(r, query ?? '')).sort((a, b) => Number(a.order) - Number(b.order)).slice(0, limit);
      if (table === MULTI) records = records.map((r) => ({ sys_id: { value: r.sys_id }, ...Object.fromEntries(String(fields).split(',').slice(1).map((f) => { const v = r.values[f.split('.')[1]!] ?? ''; return [f, { value: v, display_value: v }]; })) }));
      return { count: records.length, records };
    }),
    getRecord: vi.fn(async (t: string, s: string) => { const r = find(t, s); if (!r) throw new ServiceNowError('No Record found', 'NOT_FOUND'); return { ...r }; }),
    createRecord: vi.fn(async (t: string, f: Rec) => { const r = { ...(o.dropNames ? { ...f, name: '', answer_table: '' } : f), sys_id: next() }; db[t]!.push(r); return r; }),
    updateRecord: vi.fn(async (t: string, s: string, f: Rec) => {
      if (t === 'sys_decision' && o.denyTable) throw new ServiceNowError('ACL Exception', 'INSUFFICIENT_PRIVILEGES');
      return { ...Object.assign(find(t, s), f) };
    }),
    deleteRecord: vi.fn(async (t: string, s: string) => { db[t] = db[t]!.filter((r) => r.sys_id !== s); }),
    apiRequest: vi.fn(async (_m: string, _p: string, body: any) => ({ data: gql(body.query, body.variables) })),
    recordUrl: (t: string, s: string) => `https://x/${t}.do?sys_id=${s}`,
  };
}
const run = (c: any, tool: string, a: Rec = {}): Promise<any> => executeDecisionToolCall(c, tool, { decision_sys_id: T, ...a });
const read = (c: any) => run(c, 'get_decision_table', { name_or_sysid: T });
const PUBLISHED = { enable_publishing: 'true', status: 'published' };

describe('decision table authoring', () => {
  beforeEach(() => { process.env.WRITE_ENABLED = 'true'; });
  afterEach(() => { delete process.env.WRITE_ENABLED; });

  it('needs write access', async () => {
    delete process.env.WRITE_ENABLED;
    const c = mock();
    for (const t of ['add_decision_result', 'set_decision_row', 'publish_decision_table']) await expect(run(c, t, { label: 'x', order: 1 })).rejects.toThrow(/WRITE_ENABLED/);
    expect(c.apiRequest).not.toHaveBeenCalled();
  });

  it('adds a True/False column, sets rows and keeps their other values', async () => {
    const c = mock();
    const added = await run(c, 'add_decision_result', { label: 'Needs approval', type: 'boolean' });
    expect(added).toMatchObject({ column: { name: 'u_needs_approval', type: 'boolean' }, applies: expect.stringMatching(/^Now/) });
    for (const row of [id('d'), id('e')]) await run(c, 'set_decision_row', { row_sys_id: row, results: { 'needs Approval': true } });
    const t = await read(c);
    expect(t.result_columns.map((x: any) => x.name)).toEqual(['u_level', 'u_needs_approval']);
    expect(t.rows.map((r: any) => r.results)).toEqual([{ u_level: 'high', u_needs_approval: '1' }, { u_level: 'low', u_needs_approval: '1' }]);
    // The shared combinations themselves are left as they were.
    expect(c.find(MULTI, id('1')).values).toEqual({ u_level: 'high' });
    expect(await run(c, 'publish_decision_table')).toMatchObject({ published: false, live: true, summary: expect.stringContaining('Nothing to publish') });
    expect(c.updateRecord).not.toHaveBeenCalledWith('sys_decision', expect.anything(), expect.anything());
  });

  it('adds a row and one default row only', async () => {
    const c = mock();
    const r = await run(c, 'set_decision_row', { condition: 'u_score>=90', results: { Level: 'top' } });
    expect(r.row).toMatchObject({ order: 300, condition: 'u_score>=90^EQ', results: { u_level: 'top' } });
    await run(c, 'set_decision_row', { default_row: true, results: { Level: 'none' } });
    await expect(run(c, 'set_decision_row', { default_row: true, results: { Level: 'none' } })).rejects.toThrow(/already has a default row/);
  });

  it('refuses what does not fit before writing anything', async () => {
    const c = mock(PUBLISHED);
    const cases: Array<[Rec, RegExp]> = [
      [{ row_sys_id: id('d'), results: { Nope: 1 } }, /no result column "Nope"/], [{ row_sys_id: id('d'), condition: 'u_scor>5' }, /Inputs: u_score/],
      [{ row_sys_id: id('d'), condition: '' }, /match everything/], [{ row_sys_id: id('f'), order: 1 }, /is not in/], [{ row_sys_id: id('d') }, /Nothing to set/],
      [{ results: { Level: 'x' } }, /needs a condition/], [{ condition: 'u_score>5' }, /needs results/], [{ row_sys_id: id('d'), answer: id('1') }, /Pass results/],
      [{ row_sys_id: id('d'), results: { Level: 'x'.repeat(41) } }, /at most 40/],
    ];
    for (const [a, why] of cases) await expect(run(c, 'set_decision_row', a)).rejects.toThrow(why);
    await expect(run(c, 'add_decision_result', { label: 'level' })).rejects.toThrow(/already has the result column/);
    await expect(run(c, 'add_decision_result', { label: 'Owner', type: 'reference' })).rejects.toThrow(/needs reference/);
    await expect(run(c, 'add_decision_result', { label: 'Kind', type: 'choice' })).rejects.toThrow(/Decision Builder/);
    await expect(run(mock({ answer_table: 'sys_user_group' }), 'add_decision_result', { label: 'X' })).rejects.toThrow(/cannot have result columns/);
    expect(c.apiRequest).not.toHaveBeenCalled(); expect(c.createRecord).not.toHaveBeenCalled(); expect(c.updateRecord).not.toHaveBeenCalled();
  });

  it('does not wipe values it could not read', async () => {
    const c = mock(); c.db[MULTI] = [];
    await expect(run(c, 'set_decision_row', { row_sys_id: id('d'), results: { Level: 'x' } })).rejects.toThrow(/Nothing was changed/);
    expect(c.updateRecord).not.toHaveBeenCalled();
  });

  it('reports a row that did not save as asked', async () => {
    const c = mock(); c.updateRecord.mockResolvedValue({});
    await expect(run(c, 'set_decision_row', { row_sys_id: id('d'), order: 5 })).rejects.toMatchObject({ code: 'WRITE_NOT_APPLIED' });
  });

  it('works in a draft on a published table and takes effect on publish', async () => {
    const c = mock(PUBLISHED);
    const added = await run(c, 'add_decision_result', { label: 'Needs approval', type: 'boolean' });
    expect(added.next_step).toContain('publish_decision_table');
    const set = await run(c, 'set_decision_row', { row_sys_id: id('d'), results: { u_needs_approval: true } });
    expect(set.replaces_row).toBe(id('d'));
    await expect(run(c, 'set_decision_row', { row_sys_id: id('d'), order: 1 })).rejects.toThrow(/open draft/);

    const open = await read(c);
    expect(open.result_columns).toHaveLength(1); expect(open.rows).toHaveLength(2); expect(open.rows[0].results).toEqual({ u_level: 'high' });
    expect(open.draft.rows.map((r: any) => r.results)).toEqual([{ u_level: 'high', u_needs_approval: '1' }, { u_level: 'low', u_needs_approval: '' }]);

    expect(await run(c, 'publish_decision_table')).toMatchObject({ published: true, new_result_columns: ['Needs approval'], rows_from_draft: 1 });
    const t = await read(c);
    expect(t.draft).toBeUndefined(); expect(t.decision.state).toBe('published');
    expect(t.rows.map((r: any) => r.results)).toEqual([{ u_level: 'high', u_needs_approval: '1' }, { u_level: 'low', u_needs_approval: '' }]);
    expect(c.db.sys_decision_delta).toHaveLength(0);
    expect(await run(c, 'publish_decision_table')).toMatchObject({ published: false, summary: expect.stringContaining('already published') });
  });

  it('opens no draft when the table record cannot be changed', async () => {
    const c = mock(PUBLISHED, { denyTable: true });
    await expect(run(c, 'add_decision_result', { label: 'X' })).rejects.toThrow(/access rule.*Nothing was changed/);
    expect(c.apiRequest).not.toHaveBeenCalled();
  });

  it('removes a draft that came out incomplete', async () => {
    const c = mock(PUBLISHED, { dropNames: true });
    await expect(run(c, 'add_decision_result', { label: 'X' })).rejects.toThrow(/unfinished draft was removed/);
    expect(c.db.sys_decision_delta).toHaveLength(0); expect(c.find('sys_decision', T).delta).toBe('');
  });

  it('never calls a failed merge published', async () => {
    const c = mock(PUBLISHED, { sync: 'Failure' });
    await run(c, 'add_decision_result', { label: 'X' });
    await expect(run(c, 'publish_decision_table')).rejects.toThrow(/stopped part way.*added result column "X".*Failure/);
    expect(c.calls).not.toContain('deleteObsoleteDecisions'); expect(c.find('sys_decision', T).status).toBe('draft');
  });

  it('leaves a draft with other changes to Decision Builder', async () => {
    const c = mock(PUBLISHED);
    await run(c, 'add_decision_result', { label: 'X' });
    c.db.sys_decision_input!.push({ sys_id: id('7'), model: c.find('sys_decision', T).delta, parent: '', element: 'u_new', label: 'New', internal_type: 'string' });
    await expect(run(c, 'publish_decision_table')).rejects.toThrow(/new input "New".*Nothing was changed/);
    expect(c.calls).not.toContain('syncDecisionsFromDelta');
  });

  it('publishes a table for the first time, and says so only when it reads back', async () => {
    const c = mock({ enable_publishing: 'true', status: 'draft', active: 'false' });
    expect(await run(c, 'publish_decision_table')).toMatchObject({ published: true });
    const d = mock({ enable_publishing: 'true', status: 'draft', active: 'false' }); d.updateRecord.mockResolvedValue({});
    await expect(run(d, 'publish_decision_table')).rejects.toMatchObject({ code: 'WRITE_NOT_APPLIED' });
  });

  it('does not report a created table that lost its fields', async () => {
    const c = mock({}, { dropNames: true });
    await expect(run(c, 'create_decision_table', { name: 'New' })).rejects.toThrow(/nothing was created/);
    expect(c.db.sys_decision).toHaveLength(1);
    expect(await run(mock(), 'create_decision_table', { name: 'New' })).toMatchObject({ name: 'New', answer_table: MULTI });
  });

  it('finds a table by exact name first and asks when several match', async () => {
    const c = mock(); c.db.sys_decision!.push({ ...c.db.sys_decision![0], sys_id: id('8'), name: 'Approval routing' });
    expect((await run(c, 'get_decision_table', { name_or_sysid: 'Approval' })).decision.sys_id).toBe(T);
    await expect(run(c, 'get_decision_table', { name_or_sysid: 'appro' })).rejects.toThrow(/More than one/);
  });

  it('checks conditions and values', () => {
    expect(checkCondition('u_score>=5^ORregionLIKEa^^b^NQu_score=1', ['u_score', 'region'])).toBe('u_score>=5^ORregionLIKEa^^b^NQu_score=1^EQ');
    expect(checkCondition('u_who.manager=x^EQ', ['u_who'])).toBe('u_who.manager=x^EQ');
    expect(() => checkCondition('u_score_max>5', ['u_score'])).toThrow(/u_score_max/);
    const col = (internal_type: string) => ({ label: 'C', internal_type });
    expect(toStored(col('boolean'), 'no')).toBe('0'); expect(toStored(col('decimal'), 1.5)).toBe('1.5'); expect(toStored(col('integer'), null)).toBe('');
    for (const [t, v] of [['boolean', 'maybe'], ['integer', '1.5'], ['reference', 'Bob'], ['glide_date', '31/01/2027'], ['string', {}]] as const) expect(() => toStored(col(t), v)).toThrow();
  });
});
