/** Runs one tool against the fake instance. Rows hold only columns ServiceNow really has. */
import { beforeEach, afterEach } from 'vitest';
import { executeTool } from '../../src/tools/index.js';
import { fakeInstance, id, type FakeInstance, type FakeOptions, type Row } from '../helpers/fake-instance.js';

const ON = ['WRITE_ENABLED', 'SCRIPTING_ENABLED', 'CMDB_WRITE_ENABLED', 'NOW_ASSIST_ENABLED', 'ATF_ENABLED', 'NOWAIKIT_SKIP_MANDATORY_CHECK'];

/** Turns every tool tier on for the tests of a file. */
export function allTiers(): void {
  const saved = Object.fromEntries(ON.map((f) => [f, process.env[f]]));
  beforeEach(() => { for (const f of ON) process.env[f] = 'true'; });
  afterEach(() => { for (const f of ON) if (saved[f] === undefined) delete process.env[f]; else process.env[f] = saved[f]; });
}

export async function tool(name: string, args: Row, tables: Record<string, Row[]>, opts: FakeOptions = {}): Promise<FakeInstance & { r: any }> {
  const f = fakeInstance(tables, opts);
  return { ...f, r: await executeTool(f.client, name, args) };
}

/** A sys_id the tests use for "the record". */
export const X = id(1, 'e');
export { id };
