/** Create tools ask for the fields that a data policy makes mandatory. */
import { describe, it, expect } from 'vitest';
import { executeTool } from '../../src/tools/index.js';
import { missingRequiredFields } from '../../src/servicenow/mandatory-fields.js';
import { fakeInstance, id, type Row } from '../helpers/fake-instance.js';
import { allTiers, tool, X } from './harness.js';

let host = 0;
const missing = async (policies: Row[], rules: Row[], dictionary: Row[] = []) => {
  const { client } = fakeInstance({
    sys_db_object: [{ sys_id: id(1), name: 'incident', 'super_class.name': 'task' }, { sys_id: id(2), name: 'task', 'super_class.name': '' }],
    sys_data_policy2: policies.map((p) => ({ active: 'true', inherit: 'false', conditions: '', ...p })),
    sys_data_policy_rule: rules.map((r) => ({ mandatory: 'true', disabled: 'ignore', ...r })),
    sys_dictionary: dictionary.map((d) => ({ name: 'incident', column_label: '', default_value: '', ...d })),
  });
  // Answers are cached per instance.
  Object.defineProperty(client, 'instanceHost', { value: `acme${host++}` });
  return (await missingRequiredFields(client, 'incident', { short_description: 'x' })).map((f) => f.label);
};

describe('mandatory fields from data policies', () => {
  allTiers();
  it('finds a rule of a policy on the table, with its label', async () => {
    delete process.env.NOWAIKIT_SKIP_MANDATORY_CHECK;
    expect(await missing([{ sys_id: X, model_table: 'incident' }], [{ sys_data_policy: X, field: 'category' }], [{ element: 'category', column_label: 'Category' }])).toEqual(['Category']);
  });
  it('follows a parent table only when the policy is inherited', async () => {
    delete process.env.NOWAIKIT_SKIP_MANDATORY_CHECK;
    const rules = [{ sys_data_policy: id(1), field: 'location' }, { sys_data_policy: id(2), field: 'company' }];
    expect(await missing([{ sys_id: id(1), model_table: 'task' }, { sys_id: id(2), model_table: 'task', inherit: 'true' }], rules)).toEqual(['company']);
  });
  it('leaves out policies with a condition, read-only rules and fields with a default', async () => {
    delete process.env.NOWAIKIT_SKIP_MANDATORY_CHECK;
    expect(await missing(
      [{ sys_id: id(1), model_table: 'incident', conditions: 'state=6^EQ' }, { sys_id: id(2), model_table: 'incident', conditions: '^EQ' }],
      [{ sys_data_policy: id(1), field: 'close_code' }, { sys_data_policy: id(2), field: 'opened_at', disabled: 'true' }, { sys_data_policy: id(2), field: 'impact' }, { sys_data_policy: id(2), field: 'category' }],
      [{ element: 'impact', default_value: '3' }],
    )).toEqual(['category']);
  });
  it('a create is refused with the missing field, and list_table_config lists the policies', async () => {
    delete process.env.NOWAIKIT_SKIP_MANDATORY_CHECK;
    const f = fakeInstance({
      sys_db_object: [{ sys_id: id(1), name: 'problem', 'super_class.name': '' }],
      sys_data_policy2: [{ sys_id: X, short_description: 'Need a category', model_table: 'problem', active: 'true', inherit: 'false', conditions: '' }, { sys_id: id(5), short_description: 'Other', model_table: 'incident', active: 'true', inherit: 'false', conditions: '' }],
      sys_data_policy_rule: [{ sys_data_policy: X, field: 'category', mandatory: 'true', disabled: 'ignore' }],
      sys_dictionary: [{ name: 'problem', element: 'category', column_label: 'Category', default_value: '' }],
    });
    await expect(executeTool(f.client, 'create_problem', { short_description: 'x' })).rejects.toThrow(/Category/);
    expect(f.writes).toEqual([]);
    const { r } = await tool('list_table_config', { table: 'problem' }, f.tables);
    expect(JSON.stringify(r)).toContain('Need a category');
    expect(JSON.stringify(r)).not.toContain('Other');
  });
});
