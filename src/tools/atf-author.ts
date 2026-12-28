/**
 * Write ATF tests: a test with its steps and inputs, built from acceptance criteria and optionally
 * added to a suite, so run_atf_suite can run it straight away.
 *
 * How ServiceNow stores a test: sys_atf_test, then sys_atf_step rows that point at a step type
 * (sys_atf_step_config). Each step type declares its inputs in atf_input_variable, and the values
 * are sys_variable_value rows, plus a sys_element_mapping row for a value taken from an earlier step.
 * ServiceNow creates those rows, with defaults, when the step is
 * inserted, so this fills in the ones the caller gave. Step types and inputs are read from the
 * instance on every call: they differ between releases and applications.
 *
 * Tier 0 (Read): list_atf_step_types. Tier scripting + ATF: create_atf_test, add_atf_steps.
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { and, qv, sid } from '../utils/query.js';
import { requireAtf, requireScripting } from '../utils/permissions.js';

const val = (v: any): string => String((v && typeof v === 'object' && 'value' in v ? v.value : v) ?? '');
const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const SYS_ID = /^[0-9a-f]{32}$/i;

interface StepInput { sys_id: string; element: string; label: string; type: string; mandatory: boolean; default_value: string; reference?: string; order: number }
interface StepType { sys_id: string; name: string; category: string; env: string; inputs: StepInput[]; outputs: string[] }
interface StepArg { type?: unknown; inputs?: unknown; note?: unknown }

const STEPS_SCHEMA = {
  type: 'array',
  description: 'The steps in order. Example: [{"type":"Record Insert","inputs":{"table":"incident","field_values":{"short_description":"Test"}}},{"type":"Record Validation","inputs":{"table":"incident","record_id":"$step:1.record_id","field_values":{"state":"1"}}}]',
  items: {
    type: 'object',
    properties: {
      type: { type: 'string', description: 'Step type name from list_atf_step_types, for example "Impersonate", "Record Insert", "Record Validation" or "Run Server Side Script"' },
      inputs: { type: 'object', description: 'Input values by name or label. Field values can be an object. Use $step:1.record_id for an output of an earlier step.' },
      note: { type: 'string', description: 'Why the step is there, saved in the step notes' },
    },
    required: ['type'],
  },
};

export function getAtfAuthorToolDefinitions() {
  return [
    {
      name: 'list_atf_step_types',
      description: 'List the ATF step types this instance offers, with the inputs each one takes (name, type, required, default) and the outputs later steps can use. Call it before create_atf_test so the step names and inputs are right. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          search: { type: 'string', description: 'Only step types whose name or category contains this text, for example "record", "form" or "catalog"' },
          include_inputs: { type: 'boolean', description: 'Include inputs and outputs (default true when search is given, otherwise false)' },
          limit: { type: 'number', description: 'Max step types (default 60)' },
        },
        required: [],
      },
    },
    {
      name: 'create_atf_test',
      description: 'Create an ATF test with all its steps and inputs in one call, from acceptance criteria. Everything is checked against the step types on the instance first, so nothing is saved when a step or input is wrong. Give a suite to add it there (made if it does not exist), then run it with run_atf_suite. Prefer server steps: form and portal steps need a browser test runner. **[Scripting + ATF]**',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Test name' },
          description: { type: 'string', description: 'What it proves, ideally the acceptance criterion' },
          steps: STEPS_SCHEMA,
          suite: { type: 'string', description: 'Suite name or sys_id to add the test to. A name that does not exist is created.' },
        },
        required: ['name', 'steps'],
      },
    },
    {
      name: 'add_atf_steps',
      description: 'Add steps to the end of an existing ATF test. $step:N.output counts all steps in the test, including the ones already there. See list_atf_step_types for names and inputs. **[Scripting + ATF]**',
      inputSchema: { type: 'object', properties: { test_id: { type: 'string', description: 'sys_id of the ATF test' }, steps: STEPS_SCHEMA }, required: ['test_id', 'steps'] },
    },
  ];
}

async function loadStepTypes(client: ServiceNowClient): Promise<StepType[]> {
  const resp = await client.queryRecords({ table: 'sys_atf_step_config', query: 'active=true^ORDERBYname', fields: 'sys_id,name,deprecated,category,category.name,step_env,step_env.name', limit: 500 });
  // Filtered here: many step types leave "deprecated" empty, and an encoded query treats empty and false differently.
  return resp.records.filter((r: any) => val(r.deprecated) !== 'true').map((r: any) => ({ sys_id: val(r.sys_id), name: val(r.name), category: val(r['category.name']), env: val(r['step_env.name']), inputs: [], outputs: [] }));
}

async function loadVariables(client: ServiceNowClient, types: StepType[]): Promise<void> {
  if (!types.length) return;
  const ids = types.map((t) => t.sys_id).join(',');
  const [ins, outs] = await Promise.all([
    client.queryRecords({ table: 'atf_input_variable', query: `modelIN${ids}^active=true^ORDERBYorder`, fields: 'sys_id,model,element,column_label,internal_type,mandatory,default_value,reference,order', limit: 2000 }),
    client.queryRecords({ table: 'atf_output_variable', query: `modelIN${ids}^active=true`, fields: 'model,element', limit: 2000 }),
  ]);
  const by = new Map(types.map((t) => [t.sys_id, t]));
  for (const r of ins.records as any[]) {
    by.get(val(r.model))?.inputs.push({
      sys_id: val(r.sys_id), element: val(r.element), label: val(r.column_label), type: val(r.internal_type), mandatory: val(r.mandatory) === 'true',
      default_value: val(r.default_value), reference: val(r.reference) || undefined, order: Number(val(r.order)) || 100,
    });
  }
  for (const r of outs.records as any[]) by.get(val(r.model))?.outputs.push(val(r.element));
}

/** ServiceNow stores field values and conditions as an encoded query, and yes/no as 1 or 0. */
export function encodeInput(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (Array.isArray(value)) return value.map(String).join(',');
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).map(([k, v]) => {
      if (!/^[a-zA-Z_][\w.]*$/.test(k)) throw new ServiceNowError(`"${k}" is not a field name.`, 'INVALID_REQUEST');
      // A caret separates conditions, so one inside a value is written twice.
      return `${k}=${(typeof v === 'boolean' ? String(v) : String(v ?? '')).replace(/\^/g, '^^')}`;
    }).join('^');
  }
  return String(value);
}

/** An output of an earlier step: $step:1.record_id. The {{step:1.record_id}} form works too. */
const STEP_REF = /(?:\{\{\s*|\$)step:(\d+)\.(\w+)(?:\s*\}\})?/gi;

interface PlannedStep { type: StepType; values: Array<{ input: StepInput; raw: string }>; note: string }

/** Check every step before anything is written. All problems come back together. */
export function planSteps(steps: StepArg[], types: StepType[], existing: Array<{ outputs: string[]; name: string }> = []): PlannedStep[] {
  const problems: string[] = []; const plan: PlannedStep[] = [];
  steps.forEach((s, i) => {
    const n = existing.length + i + 1;
    const type = types.find((t) => t.name === s.type) ?? types.find((t) => norm(t.name) === norm(s.type));
    if (!type) {
      const words = norm(s.type).split(' ').filter((w) => w.length > 2);
      const score = (t: StepType) => words.filter((w) => norm(t.name).split(' ').includes(w)).length;
      const near = types.filter((t) => score(t) > 0).sort((a, b) => score(b) - score(a) || a.name.length - b.name.length).slice(0, 5).map((t) => t.name);
      problems.push(`Step ${n}: there is no step type "${String(s.type ?? '')}" on this instance.${near.length ? ` Close matches: ${near.join(', ')}.` : ' Use list_atf_step_types.'}`);
      plan.push({ type: { sys_id: '', name: '', category: '', env: '', inputs: [], outputs: [] }, values: [], note: '' });
      return;
    }
    const given = s.inputs && typeof s.inputs === 'object' && !Array.isArray(s.inputs) ? s.inputs as Record<string, unknown> : {};
    const values: PlannedStep['values'] = [];
    for (const [key, v] of Object.entries(given)) {
      const input = type.inputs.find((x) => x.element === key) ?? type.inputs.find((x) => norm(x.element) === norm(key) || norm(x.label) === norm(key));
      if (!input) { problems.push(`Step ${n} (${type.name}): no input "${key}". It takes ${type.inputs.map((x) => x.element).join(', ') || 'no inputs'}.`); continue; }
      const raw = encodeInput(v);
      for (const m of raw.matchAll(STEP_REF)) {
        const target = Number(m[1]); const out = m[2]!;
        const src = target <= existing.length ? existing[target - 1] : plan[target - existing.length - 1]?.type;
        if (target >= n || !src) problems.push(`Step ${n} (${type.name}): $step:${target}.${out} must point at an earlier step.`);
        else if (src.outputs.length && !src.outputs.includes(out)) problems.push(`Step ${n} (${type.name}): step ${target} (${src.name}) has no output "${out}". It has ${src.outputs.join(', ')}.`);
        else if (!src.outputs.length && src.name) problems.push(`Step ${n} (${type.name}): step ${target} (${src.name}) has no outputs to use.`);
      }
      values.push({ input, raw });
    }
    for (const input of type.inputs) {
      if (input.mandatory && !input.default_value && !values.some((x) => x.input === input && x.raw !== '')) problems.push(`Step ${n} (${type.name}): "${input.element}" is required.`);
    }
    plan.push({ type, values, note: String(s.note ?? '') });
  });
  if (problems.length) throw new ServiceNowError(`Nothing was saved. Fix these first:\n- ${problems.join('\n- ')}`, 'INVALID_ATF_STEPS');
  return plan;
}

async function writeSteps(client: ServiceNowClient, testId: string, plan: PlannedStep[], existingIds: string[], firstOrder: number, created: string[]): Promise<any[]> {
  const ids = [...existingIds]; const out: any[] = [];
  for (const [i, p] of plan.entries()) {
    // Inactive until its inputs are in: the last update makes ServiceNow write the step description from them.
    const rec: any = await client.createRecord('sys_atf_step', { test: testId, step_config: p.type.sys_id, order: String(firstOrder + i), active: 'false', ...(p.note ? { notes: p.note } : {}) });
    const stepId = val(rec.sys_id); created.push(stepId); ids.push(stepId);
    const rows = await client.queryRecords({ table: 'sys_variable_value', query: `document=sys_atf_step^document_key=${sid(stepId)}`, fields: 'sys_id,variable', limit: 200 });
    const rowFor = new Map((rows.records as any[]).map((r) => [val(r.variable), val(r.sys_id)]));
    for (const { input, raw } of p.values) {
      const value = raw.replace(STEP_REF, (_m, n: string, o: string) => `{{step['${ids[Number(n) - 1]}'].${o}}}`);
      const row = rowFor.get(input.sys_id);
      if (row) await client.updateRecord('sys_variable_value', row, { value });
      else await client.createRecord('sys_variable_value', { document: 'sys_atf_step', document_key: stepId, variable: input.sys_id, value, order: String(input.order) });
      // An input that uses an earlier step is only resolved at run time when it is also mapped here.
      if (value !== raw) await client.createRecord('sys_element_mapping', { table: `var__m_atf_input_variable_${p.type.sys_id}`, id: stepId, field: input.element, value });
    }
    await client.updateRecord('sys_atf_step', stepId, { active: 'true' });
    out.push({ step: ids.length, step_id: stepId, type: p.type.name });
  }
  return out;
}

const isUi = (t: StepType) => /^ui$/i.test(t.env.trim());

/** The steps of a test in order, with readable inputs. Used by get_atf_test too. */
export async function readSteps(client: ServiceNowClient, testId: string): Promise<any[]> {
  const steps = await client.queryRecords({ table: 'sys_atf_step', query: `test=${sid(testId)}^ORDERBYorder`, fields: 'sys_id,order,active,description,notes,step_config,step_config.name', limit: 200 });
  if (!steps.records.length) return [];
  const ids = steps.records.map((s: any) => val(s.sys_id));
  const [values, mapped] = await Promise.all([
    client.queryRecords({ table: 'sys_variable_value', query: `document=sys_atf_step^document_keyIN${ids.join(',')}^ORDERBYorder`, fields: 'document_key,variable.element,value', limit: 3000 }),
    client.queryRecords({ table: 'sys_element_mapping', query: `idIN${ids.join(',')}^tableSTARTSWITHvar__m_atf_input_variable_`, fields: 'id,field,value', limit: 3000 }),
  ]);
  const all = [...(values.records as any[]).map((v) => [v.document_key, v['variable.element'], v.value]), ...(mapped.records as any[]).map((v) => [v.id, v.field, v.value])];
  const index = new Map(ids.map((id: string, i: number) => [id, i + 1]));
  const inputs = new Map<string, Record<string, string>>();
  for (const [stepKey, element, stored] of all) {
    const text = val(stored); if (!text) continue;
    const key = val(stepKey); if (!inputs.has(key)) inputs.set(key, {});
    inputs.get(key)![val(element)] = text.replace(/\{\{\s*step\['([0-9a-f]{32})'\]\.(\w+)\s*\}\}/gi, (m, id: string, o: string) => (index.has(id) ? `$step:${index.get(id)}.${o}` : m));
  }
  return steps.records.map((s: any, i: number) => ({ step: i + 1, step_id: val(s.sys_id), type: val(s['step_config.name']), active: val(s.active) !== 'false', inputs: inputs.get(val(s.sys_id)) ?? {}, description: val(s.description) || undefined, notes: val(s.notes) || undefined }));
}

function stepArgs(v: unknown): StepArg[] {
  if (!Array.isArray(v) || !v.length || v.some((s) => !s || typeof s !== 'object')) throw new ServiceNowError('steps must be a list with at least one step, each with a type and inputs.', 'INVALID_REQUEST');
  if (v.length > 60) throw new ServiceNowError('A test can have at most 60 steps in one call. Split it into smaller tests.', 'INVALID_REQUEST');
  return v as StepArg[];
}

/** Load inputs and outputs for the step types a call names. */
async function typesFor(client: ServiceNowClient, steps: StepArg[]): Promise<StepType[]> {
  const all = await loadStepTypes(client);
  const names = new Set(steps.map((s) => norm(s.type)));
  await loadVariables(client, all.filter((t) => names.has(norm(t.name))));
  return all;
}

export async function executeAtfAuthorToolCall(client: ServiceNowClient, name: string, args: Record<string, any>): Promise<any> {
  switch (name) {
    case 'list_atf_step_types': {
      const search = norm(args.search);
      const limit = Math.min(Math.max(Number(args.limit) || 60, 1), 300);
      const all = await loadStepTypes(client);
      const found = all.filter((t) => !search || norm(`${t.name} ${t.category}`).includes(search));
      const shown = found.slice(0, limit);
      const withInputs = args.include_inputs ?? !!search;
      if (withInputs) await loadVariables(client, shown);
      return {
        count: shown.length, total: found.length,
        step_types: shown.map((t) => ({
          name: t.name, category: t.category || undefined, runs_in: isUi(t) ? 'browser (needs a test runner)' : 'server',
          ...(withInputs ? {
            inputs: t.inputs.map((x) => ({ name: x.element, label: x.label, type: x.type, required: x.mandatory || undefined, default: x.default_value && !/^javascript:/i.test(x.default_value) ? x.default_value : undefined, reference: x.reference })),
            outputs: t.outputs,
          } : {}),
        })),
        ...(found.length > shown.length ? { note: `Showing ${shown.length} of ${found.length}. Use search to narrow it down.` } : {}),
      };
    }

    case 'create_atf_test': {
      requireScripting(); requireAtf();
      const title = String(args.name ?? '').trim();
      if (!title) throw new ServiceNowError('name is required', 'INVALID_REQUEST');
      const steps = stepArgs(args.steps);
      const plan = planSteps(steps, await typesFor(client, steps));
      const wanted = String(args.suite ?? '').trim();
      let suite: { sys_id: string; name: string; created?: boolean } | undefined;
      if (wanted) {
        const found = await client.queryRecords({ table: 'sys_atf_test_suite', query: SYS_ID.test(wanted) ? `sys_id=${wanted}` : `name=${qv(wanted, 'suite')}`, fields: 'sys_id,name', limit: 1 });
        if (found.records.length) suite = { sys_id: val((found.records[0] as any).sys_id), name: val((found.records[0] as any).name) };
        else if (SYS_ID.test(wanted)) throw new ServiceNowError('That suite was not found. Nothing was saved.', 'NOT_FOUND');
      }
      const test: any = await client.createRecord('sys_atf_test', { name: title, description: String(args.description ?? ''), active: 'true' });
      const testId = val(test.sys_id);
      let written: any[];
      try {
        written = await writeSteps(client, testId, plan, [], 1, []);
        if (wanted) {
          if (!suite) {
            const s: any = await client.createRecord('sys_atf_test_suite', { name: wanted, active: 'true', description: 'Created with NowAIKit' });
            suite = { sys_id: val(s.sys_id), name: wanted, created: true };
          }
          const last = await client.queryRecords({ table: 'sys_atf_test_suite_test', query: `test_suite=${suite.sys_id}^ORDERBYDESCorder`, fields: 'order', limit: 1 });
          await client.createRecord('sys_atf_test_suite_test', { test_suite: suite.sys_id, test: testId, order: String((Number(val((last.records[0] as any)?.order)) || 0) + 100) });
        }
      } catch (e) {
        // Half a test is worse than none, and it was made a moment ago by this call.
        if (suite?.created) await client.deleteRecord('sys_atf_test_suite', suite.sys_id).catch(() => undefined);
        const removed = await client.deleteRecord('sys_atf_test', testId).then(() => true, () => false);
        throw new ServiceNowError(`The test could not be finished${removed ? ', so it was removed again and nothing was saved' : `, and an incomplete test was left behind (${client.recordUrl('sys_atf_test', testId)})`}. The account needs the atf_test_designer role or admin, and write access to test step inputs (sys_variable_value). ServiceNow said: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]}`, 'ATF_CREATE_FAILED');
      }
      const ui = plan.filter((p) => isUi(p.type)).length;
      return {
        action: 'created', test_id: testId, name: title, url: client.recordUrl('sys_atf_test', testId), steps: written, suite,
        ...(ui ? { note: `${ui} step${ui === 1 ? '' : 's'} run in a browser, so a client test runner has to be open when the test runs.` } : {}),
        next_step: suite ? `run_atf_suite with sys_id ${suite.sys_id}` : 'Open the test and choose Run Test, or add it to a suite to run it with run_atf_suite.',
      };
    }

    case 'add_atf_steps': {
      requireScripting(); requireAtf();
      const testId = sid(args.test_id, 'test_id');
      const test: any = await client.getRecord('sys_atf_test', testId, 'sys_id,name');
      if (!val(test?.sys_id)) throw new ServiceNowError('That ATF test was not found.', 'NOT_FOUND');
      const steps = stepArgs(args.steps);
      const have = await client.queryRecords({ table: 'sys_atf_step', query: and(`test=${testId}`, 'ORDERBYorder'), fields: 'sys_id,order,step_config,step_config.name', limit: 200 });
      const all = await typesFor(client, [...steps, ...have.records.map((r: any) => ({ type: val(r['step_config.name']) }))]);
      const existing = have.records.map((r: any) => ({ name: val(r['step_config.name']), outputs: all.find((t) => t.sys_id === val(r.step_config))?.outputs ?? [] }));
      const plan = planSteps(steps, all, existing);
      const first = Math.max(0, ...have.records.map((r: any) => Number(val(r.order)) || 0)) + 1;
      const created: string[] = [];
      try {
        const written = await writeSteps(client, testId, plan, have.records.map((r: any) => val(r.sys_id)), first, created);
        return { action: 'steps_added', test_id: testId, name: val(test.name), url: client.recordUrl('sys_atf_test', testId), steps: written };
      } catch (e) {
        for (const id of created) await client.deleteRecord('sys_atf_step', id).catch(() => undefined);
        throw e;
      }
    }

    default:
      return null;
  }
}
