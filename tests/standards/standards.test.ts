import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STANDARDS_TEMPLATE, checkRecord, loadStandards, parseStandards, standardsForCall, standardsPaths } from '../../src/standards/index.js';
import { executeStandardsToolCall } from '../../src/tools/standards.js';
import { getCapabilityMeta, teamRulesFor } from '../../src/prompts/index.js';
import { serverInstructions } from '../../src/server-instructions.js';

const A = 'a'.repeat(32); const B = 'b'.repeat(32); const U = 'c'.repeat(32);
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'std-')); process.env.NOWAIKIT_STANDARDS_FILE = join(dir, 's.md'); });
afterEach(() => { delete process.env.NOWAIKIT_STANDARDS_FILE; rmSync(dir, { recursive: true, force: true }); });
const write = (t = STANDARDS_TEMPLATE) => writeFileSync(join(dir, 's.md'), t);

describe('reading the standards file', () => {
  it('reads every rule and check of the starter file without a problem', () => {
    const s = parseStandards(STANDARDS_TEMPLATE);
    expect(s.problems).toEqual([]);
    expect(s.rules.map((r) => r.id)).toEqual(['NAM-01', 'NAM-02', 'COD-01', 'COD-02', 'COD-03', 'TST-01']);
    expect(s.rules.filter((r) => r.checks.length)).toHaveLength(5);
    expect(s.rules[0]!.section).toBe('Naming');
  });
  it('reports a check it cannot read, a bad pattern and a repeated ID, and keeps the rest', () => {
    const s = parseStandards('- NAM-01: One\n  check: nonsense\n- NAM-01: Two\n  check: sys_script.name must match ([\n- **NAM-03**: Three\n  goes on here');
    expect(s.problems).toHaveLength(3);
    expect(s.rules[2]).toMatchObject({ id: 'NAM-03', text: 'Three goes on here' });
  });
  it('ignores rules inside a code block', () => expect(parseStandards('```\n- NAM-01: Example\n```').rules).toEqual([]));
  it('looks in the project first, then in the home folder, and only at the given file when one is set', () => {
    expect(standardsPaths('/p', '/h', {})).toEqual([join('/p', 'nowaikit.standards.md'), join('/p', '.nowaikit', 'standards.md'), join('/h', '.config', 'nowaikit', 'standards.md')]);
    expect(standardsPaths('/p', '/h', { NOWAIKIT_STANDARDS_FILE: 'x.md' })).toHaveLength(1);
  });
});

describe('testing a record', () => {
  const { rules } = parseStandards(STANDARDS_TEMPLATE);
  it('names each broken rule and what was found', () => {
    const v = checkRecord(rules, 'sys_script_include', { name: 'Helper', script: `var x = '${A}';`, description: '' });
    expect(v.map((x) => x.rule)).toEqual(['NAM-01', 'COD-02', 'COD-03']);
    expect(v[1]!.found).toContain(A);
  });
  it('passes a record that follows them, and leaves out fields it was not given', () => {
    expect(checkRecord(rules, 'sys_script_include', { name: 'AcmeHelper', script: 'x', description: 'Does x' })).toEqual([]);
    expect(checkRecord(rules, 'sys_script_include', { name: 'AcmeHelper' })).toEqual([]);
  });
  it('checks what a build tool saves, also inside fields and create_record', () => {
    const s = parseStandards(STANDARDS_TEMPLATE);
    expect(standardsForCall('create_business_rule', { name: 'x', script: 'current.update();' }, s).map((v) => v.rule)).toEqual(['COD-01']);
    expect(standardsForCall('update_script_include', { sys_id: A, fields: { name: 'Bad' } }, s).map((v) => v.rule)).toEqual(['NAM-01']);
    expect(standardsForCall('create_record', { table: 'sys_update_set', fields: { name: 'test' } }, s).map((v) => v.rule)).toEqual(['NAM-02']);
    expect(standardsForCall('push_artifact', { table: 'sys_script', sys_id: A, fields: { script: 'current.update()' } }, s)).toHaveLength(1);
    expect(standardsForCall('clone_artifact', { table: 'sys_script_include', new_name: 'Copy' }, s)).toHaveLength(1);
    expect(standardsForCall('bulk_create_records', { table: 'sys_update_set', records: [{ name: 'a' }, { name: 'STRY0012345 - Laptop' }] }, s)).toHaveLength(1);
    expect(standardsForCall('create_incident', { name: 'x' }, s)).toEqual([]);
    expect(standardsForCall('create_business_rule', { script: 'current.update();' }, null)).toEqual([]);
  });
});

describe('where the standards are used', () => {
  it('does not take a link to another record for a sys_id in a script', () => {
    const rules = [{ id: 'COD-02', text: 'No sys_ids in scripts', section: '', checks: [{ table: '*', field: 'script', mode: 'not_match', pattern: /[0-9a-f]{32}/ }] }] as any;
    expect(checkRecord(rules, 'sys_atf_schedule', { script: 'a'.repeat(32) })).toEqual([]);
    expect(checkRecord(rules, 'sys_script', { script: `gr.get('${'a'.repeat(32)}')` })).toHaveLength(1);
  });
  it('reaches builds and reviews, not other skills, and nothing without a file', () => {
    const rules = (n: string) => teamRulesFor(getCapabilityMeta().find((c) => c.name === n)!);
    expect(rules('review-code')).toBe('');
    write();
    expect(rules('review-code')).toContain('NAM-01: Script includes start with our prefix.');
    expect(rules('build-business-rule')).toContain('TEAM STANDARDS');
    expect(rules('scan-cmdb')).toBe('');
    expect(serverInstructions()).toContain('get_team_standards');
  });
  it('picks up a change to the file', () => {
    write('- NAM-01: One'); expect(loadStandards()!.rules).toHaveLength(1);
    write('- NAM-01: One\n- NAM-02: Two, which is longer'); 
    // Same second on a coarse clock is possible, so only the file size is certain to differ.
    expect(loadStandards()!.rules).toHaveLength(2);
  });
});

describe('the tools', () => {
  const client = (o: any = {}) => ({
    recordUrl: (t: string, id: string) => `https://x/${t}/${id}`,
    getRecord: vi.fn(async (t: string) => t === 'sys_update_set' ? { sys_id: U, name: 'wrong name' } : { sys_id: A, name: 'Helper', script: '', description: 'd' }),
    queryRecords: vi.fn(async (q: any) => {
      if (q.table === 'sys_update_xml') return { records: [{ name: `sys_script_include_${A}` }, { name: `sys_script_${B}` }, { name: 'sys_dictionary_task_null' }] };
      if (q.table === 'sys_script' && o.denied) throw new Error('403');
      return { records: q.table === 'sys_script' ? [{ sys_id: B, name: 'BR', script: 'current.update()' }] : [{ sys_id: A, name: 'Helper', script: '', description: 'd' }] };
    }),
  }) as any;
  it('says how to start when there is no file', async () => {
    expect((await executeStandardsToolCall(client(), 'get_team_standards', {})).note).toContain('nowaikit standards init');
    await expect(executeStandardsToolCall(client(), 'check_team_standards', { update_set_id: U })).rejects.toThrow('no standards file');
  });
  it('checks the update set itself and every record in it', async () => {
    write();
    const r = await executeStandardsToolCall(client(), 'check_team_standards', { update_set_id: U });
    expect(r).toMatchObject({ result: 'rules broken', broken_rules: 3, records_checked: 3 });
    expect(r.judge_yourself).toEqual([{ id: 'TST-01', rule: 'Every new business rule comes with an ATF test.' }]);
  });
  it('checks a large update set completely, in small groups and once per record', async () => {
    write();
    const hex = (n: number) => n.toString(16).padStart(32, '0');
    const names = Array.from({ length: 1300 }, (_, i) => ({ name: `sys_script_${hex(i % 1200)}` }));
    const c = client();
    c.queryRecords = vi.fn(async (q: any) => {
      if (q.table === 'sys_update_xml') return { records: names.slice(q.offset, q.offset + q.limit) };
      const ids = q.query.replace('sys_idIN', '').split(',');
      expect(ids.length).toBeLessThanOrEqual(50);
      return { records: ids.filter((x: string) => x !== hex(7)).map((x: string) => ({ sys_id: x, name: 'BR', script: 'ok' })) };
    });
    const r = await executeStandardsToolCall(c, 'check_team_standards', { update_set_id: U });
    expect(r.records_checked).toBe(1200);
    expect(r.notes).toEqual([expect.stringContaining('1 record is in the update set but could not be found')]);
    expect(r.note).toBeUndefined();
  });
  it('says which table it could not read instead of passing it', async () => {
    write();
    expect((await executeStandardsToolCall(client({ denied: true }), 'check_team_standards', { update_set_id: U })).notes[0]).toContain('sys_script could not be read');
  });
});
