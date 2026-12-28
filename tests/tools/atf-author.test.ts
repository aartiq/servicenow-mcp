import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { encodeInput, executeAtfAuthorToolCall, planSteps, readSteps } from '../../src/tools/atf-author.js';

const id = (c: string) => c.repeat(32);
const INS = id('1'); const VAL = id('2'); const IMP = id('3');
const input = (n: number, model: string, element: string, extra: Record<string, unknown> = {}) => ({ sys_id: `${String(n).padStart(2, '0')}${'f'.repeat(30)}`, model, element, column_label: element.replace('_', ' '), internal_type: 'string', mandatory: 'false', default_value: '', reference: '', order: '100', ...extra });
const INPUTS = [
  input(1, INS, 'table', { mandatory: 'true' }), input(2, INS, 'field_values', { mandatory: 'true', internal_type: 'template_value', column_label: 'Field values' }),
  input(3, VAL, 'table', { mandatory: 'true' }), input(4, VAL, 'record_id', { mandatory: 'true', column_label: 'Record' }), input(5, VAL, 'field_values'),
  input(6, IMP, 'user', { mandatory: 'true' }),
];

function mock(o: { failOn?: string } = {}) {
  let n = 0; const created: Array<{ table: string; sys_id: string; fields: any }> = [];
  const c = {
    created,
    queryRecords: vi.fn(async ({ table, query }: any) => {
      const records = table === 'sys_atf_step_config' ? [
        { sys_id: INS, name: 'Record Insert', deprecated: '', 'category.name': 'Server', 'step_env.name': 'Server - Independent' },
        { sys_id: VAL, name: 'Record Validation', deprecated: 'false', 'category.name': 'Server', 'step_env.name': 'Server - Independent' },
        { sys_id: IMP, name: 'Impersonate', deprecated: 'false', 'category.name': 'Server', 'step_env.name': 'Server - Independent' },
        { sys_id: id('9'), name: 'Old Step', deprecated: 'true' }]
        : table === 'atf_input_variable' ? INPUTS.filter((i) => query.includes(i.model))
          : table === 'atf_output_variable' ? [{ model: INS, element: 'record_id' }, { model: INS, element: 'table' }].filter((x) => query.includes(x.model))
            : table === 'sys_variable_value' ? INPUTS.map((i) => ({ sys_id: `v-${i.element}-${i.sys_id}`, variable: i.sys_id })) : [];
      return { count: records.length, records };
    }),
    createRecord: vi.fn(async (table: string, fields: any) => { if (table === o.failOn) throw new Error('ACL Exception'); const sys_id = `${(++n).toString(16).padStart(4, '0')}${'a'.repeat(28)}`; created.push({ table, sys_id, fields }); return { sys_id }; }),
    updateRecord: vi.fn(async () => ({})), deleteRecord: vi.fn(async () => undefined),
    getRecord: vi.fn(), recordUrl: (t: string, s: string) => `https://x/${t}.do?sys_id=${s}`,
  };
  return c;
}
const run = (c: any, a: any) => executeAtfAuthorToolCall(c, 'create_atf_test', a);
const GOOD = [
  { type: 'record insert', inputs: { table: 'incident', 'Field values': { impact: 1, short_description: 'a^b' } } },
  { type: 'Record Validation', inputs: { table: 'incident', record_id: '$step:1.record_id', field_values: { priority: '1' } } },
];

describe('writing ATF tests', () => {
  beforeEach(() => { for (const k of ['WRITE_ENABLED', 'SCRIPTING_ENABLED', 'ATF_ENABLED']) process.env[k] = 'true'; });
  afterEach(() => { for (const k of ['WRITE_ENABLED', 'SCRIPTING_ENABLED', 'ATF_ENABLED']) delete process.env[k]; });

  it('needs scripting and ATF', async () => {
    delete process.env.ATF_ENABLED;
    const c = mock(); await expect(run(c, { name: 'x', steps: GOOD })).rejects.toThrow(/ATF_ENABLED/);
    expect(c.createRecord).not.toHaveBeenCalled();
  });

  it('writes steps in order, fills the inputs and links the reference', async () => {
    const c = mock(); const r = await run(c, { name: 'Priority', steps: GOOD, suite: 'My suite' });
    const steps = c.created.filter((x) => x.table === 'sys_atf_step');
    expect(steps.map((s) => s.fields.order)).toEqual(['1', '2']);
    const ref = `{{step['${steps[0]!.sys_id}'].record_id}}`;
    expect(c.updateRecord).toHaveBeenCalledWith('sys_variable_value', expect.stringContaining('field_values'), { value: 'impact=1^short_description=a^^b' });
    expect(c.updateRecord).toHaveBeenCalledWith('sys_variable_value', expect.stringContaining('record_id'), { value: ref });
    // Without this row ServiceNow uses the reference as plain text (seen on a live instance).
    expect(c.created.filter((x) => x.table === 'sys_element_mapping').map((x) => x.fields)).toEqual([{ table: `var__m_atf_input_variable_${VAL}`, id: steps[1]!.sys_id, field: 'record_id', value: ref }]);
    expect(r.suite).toMatchObject({ name: 'My suite', created: true });
    expect(r.next_step).toContain('run_atf_suite');
  });

  it('saves nothing when a step is wrong, and reports every problem at once', async () => {
    const c = mock();
    const bad = [{ type: 'Insert Record', inputs: {} }, { type: 'Record Validation', inputs: { tabel: 'incident', record_id: '{{step:2.record_id}}' } }, { type: 'Old Step' }];
    const err = await run(c, { name: 'x', steps: bad }).catch((e: Error) => e.message);
    expect(err).toMatch(/no step type "Insert Record".*Record Insert/); expect(err).toMatch(/no input "tabel"/); expect(err).toMatch(/earlier step/); expect(err).toMatch(/"table" is required/); expect(err).toMatch(/no step type "Old Step"/);
    expect(c.createRecord).not.toHaveBeenCalled();
  });

  it('refuses an output the earlier step does not have', () => {
    const t = [{ sys_id: INS, name: 'Record Insert', category: '', env: '', inputs: [], outputs: ['record_id'] }, { sys_id: VAL, name: 'Record Validation', category: '', env: '', inputs: [{ sys_id: 'i', element: 'record_id', label: 'Record', type: 's', mandatory: false, default_value: '', order: 1 }], outputs: [] }];
    expect(() => planSteps([{ type: 'Record Insert' }, { type: 'Record Validation', inputs: { record_id: '{{step:1.nope}}' } }], t)).toThrow(/no output "nope"/);
  });

  it('removes the test again when ServiceNow refuses part of it', async () => {
    const c = mock({ failOn: 'sys_element_mapping' });
    await expect(run(c, { name: 'x', steps: GOOD })).rejects.toThrow(/nothing was saved.*ACL Exception/);
    expect(c.deleteRecord).toHaveBeenCalledWith('sys_atf_test', c.created.find((x) => x.table === 'sys_atf_test')!.sys_id);
  });

  it('reads steps back with step numbers instead of sys_ids', async () => {
    const c = { queryRecords: vi.fn(async ({ table }: any) => ({ records: table === 'sys_atf_step' ? [{ sys_id: id('a'), 'step_config.name': 'Record Insert' }, { sys_id: id('b'), 'step_config.name': 'Record Validation' }]
      : table === 'sys_element_mapping' ? [{ id: id('b'), field: 'record_id', value: `{{step['${id('a')}'].record_id}}` }] : [{ document_key: id('a'), 'variable.element': 'table', value: 'incident' }] })) };
    const steps = await readSteps(c as any, id('c'));
    expect(steps[0]).toMatchObject({ step: 1, type: 'Record Insert', inputs: { table: 'incident' } });
    expect(steps[1].inputs).toEqual({ record_id: '$step:1.record_id' });
  });

  it('encodes values the way ServiceNow stores them', () => {
    expect(encodeInput(true)).toBe('1'); expect(encodeInput({ a: 'x', 'b.c': null })).toBe('a=x^b.c='); expect(encodeInput('state=1^ORstate=2')).toBe('state=1^ORstate=2');
    expect(() => encodeInput({ 'a^b': 1 })).toThrow(/field name/);
  });
});
