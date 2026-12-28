/**
 * M2: one tool result cannot fill the model's context. An oversized result is trimmed row by row
 * and says how many rows were left out and how to get them.
 */
import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import { capResult, maxOutputChars, modelText } from '../../src/utils/model-output.js';
import { toolResult } from '../../src/utils/tasks.js';
import { executeTool, getCatalogTool } from '../../src/tools/index.js';
import { ServiceNowClient } from '../../src/servicenow/client.js';

const saved = process.env.NOWAIKIT_MAX_OUTPUT_CHARS;
beforeEach(() => { delete process.env.NOWAIKIT_MAX_OUTPUT_CHARS; });
afterAll(() => { if (saved === undefined) delete process.env.NOWAIKIT_MAX_OUTPUT_CHARS; else process.env.NOWAIKIT_MAX_OUTPUT_CHARS = saved; vi.restoreAllMocks(); });

const row = (i: number) => ({ sys_id: String(i).padStart(32, '0'), number: `INC${String(i).padStart(7, '0')}`, short_description: 'x'.repeat(400) });
const rows = (n: number) => Array.from({ length: n }, (_, i) => row(i));

describe('maxOutputChars', () => {
  it('defaults to 100,000 characters and can be changed or switched off', () => {
    expect(maxOutputChars()).toBe(100_000);
    process.env.NOWAIKIT_MAX_OUTPUT_CHARS = '250000';
    expect(maxOutputChars()).toBe(250_000);
    process.env.NOWAIKIT_MAX_OUTPUT_CHARS = '0';
    expect(maxOutputChars()).toBe(Infinity);
    process.env.NOWAIKIT_MAX_OUTPUT_CHARS = 'off';
    expect(maxOutputChars()).toBe(Infinity);
    process.env.NOWAIKIT_MAX_OUTPUT_CHARS = 'banana';
    expect(maxOutputChars()).toBe(100_000);
  });
});

describe('capResult', () => {
  it('leaves an ordinary result alone', () => {
    const result = { count: 10, records: rows(10) };
    expect(capResult(result)).toEqual({ result, truncated: false });
  });

  it('drops rows from the end until the result fits, and says how many more there are', () => {
    const result = { count: 1000, records: rows(1000), summary: 'Found 1000 record(s)' };
    const capped = capResult(result);
    const out = capped.result as any;
    expect(capped.truncated).toBe(true);
    expect(modelText(out).length).toBeLessThanOrEqual(100_000);
    expect(out.records.length).toBeGreaterThan(100);
    expect(out.records[0]).toEqual(row(0));
    expect(out).toMatchObject({ truncated: true, returned: out.records.length, omitted: 1000 - out.records.length, summary: 'Found 1000 record(s)', count: 1000 });
    expect(out.truncation_note).toMatch(new RegExp(`showing ${out.records.length} of 1000 records, ${1000 - out.records.length} more not shown`));
    expect(out.truncation_note).toMatch(/fields/);
    expect(out.truncation_note).toMatch(new RegExp(`limit and offset \\(offset ${out.records.length} continues from here\\)`));
    // It keeps as many rows as fit: one more would be over the limit.
    const oneMore = { ...out, records: rows(out.records.length + 1) };
    expect(modelText(oneMore).length).toBeGreaterThan(100_000);
    // The original is not modified.
    expect(result.records).toHaveLength(1000);
  });

  it('shortens the largest list when a result has several', () => {
    const out = capResult({ small: [1, 2, 3], flows: rows(500), other: 'kept' }, 20_000).result as any;
    expect(out.small).toEqual([1, 2, 3]);
    expect(out.other).toBe('kept');
    expect(out.flows.length).toBeLessThan(500);
    expect(out.truncation_note).toMatch(/of 500 flows/);
  });

  it('handles a bare array', () => {
    const out = capResult(rows(500), 20_000).result as any;
    expect(out.items.length).toBeLessThan(500);
    expect(out).toMatchObject({ truncated: true, omitted: 500 - out.items.length });
  });

  it('cuts the text, with a note, when there is no list to shorten', () => {
    const capped = capResult({ text: 'y'.repeat(300_000) });
    expect(capped.truncated).toBe(true);
    expect(typeof capped.result).toBe('string');
    expect((capped.result as string).length).toBeLessThanOrEqual(100_000);
    expect(capped.result).toMatch(/\[Output truncated: the result was 300,0\d\d characters, over the 100,000-character limit/);
    expect(capped.result).toMatch(/fields, limit and offset/);
  });

  it('does nothing when the cap is off', () => {
    process.env.NOWAIKIT_MAX_OUTPUT_CHARS = '0';
    const result = { records: rows(1000) };
    expect(capResult(result).truncated).toBe(false);
  });
});

describe('toolResult', () => {
  it('caps the text and the structured copy alike', () => {
    const out = toolResult({ count: 1000, records: rows(1000) }) as any;
    expect(out.content[0].text.length).toBeLessThanOrEqual(100_000);
    expect(out.structuredContent.truncated).toBe(true);
    expect(out.structuredContent.records.length).toBeLessThan(1000);
    expect(JSON.parse(out.content[0].text).truncation_note).toMatch(/more not shown/);
  });

  it('views opt out, because they render the whole object', () => {
    const out = toolResult({ records: rows(1000) }, { structured: true, uncapped: true }) as any;
    expect(out.structuredContent.records).toHaveLength(1000);
  });
});

describe('list tools ask for a bounded result', () => {
  let urls: URL[] = [];
  beforeEach(() => {
    urls = [];
    (globalThis as any).fetch = vi.fn(async (input: any) => {
      urls.push(new URL(String(input)));
      return new Response(JSON.stringify({ result: Array.from({ length: 10 }, (_, i) => ({ sys_id: String(i), name: `n${i}` })) }), { status: 200 });
    });
  });
  const client = () => new ServiceNowClient({ instanceUrl: 'https://cap-mock.service-now.com', authMethod: 'basic', basic: { username: 'u', password: 'p' }, maxRetries: 0 });

  it('list_flows sends a limit and a column list, and takes its own', async () => {
    await executeTool(client(), 'list_flows', {});
    expect(urls[0].searchParams.get('sysparm_limit')).toBe('50');
    expect(urls[0].searchParams.get('sysparm_fields')).toMatch(/^sys_id,name,/);
    await executeTool(client(), 'list_flows', { fields: 'sys_id,name,label_cache', limit: 5 });
    expect(urls[1].searchParams.get('sysparm_fields')).toBe('sys_id,name,label_cache');
    expect(urls[1].searchParams.get('sysparm_limit')).toBe('5');
    expect(getCatalogTool('list_flows')!.inputSchema.properties).toHaveProperty('fields');
  });

  it.each([
    ['list_relationships', { ci_sys_id: 'a'.repeat(32) }],
    ['list_discovery_schedules', {}],
    ['list_mid_servers', {}],
    ['service_mapping_summary', { service_sys_id: 'a'.repeat(32) }],
    ['list_csm_products', {}],
    ['list_portal_themes', {}],
    ['list_subflows', {}],
  ])('%s sends sysparm_limit on every list request', async (tool, args) => {
    await executeTool(client(), tool, args);
    const lists = urls.filter((u) => /\/api\/now\/table\/[a-z_0-9]+$/.test(u.pathname));
    expect(lists.length).toBeGreaterThan(0);
    for (const u of lists) expect(Number(u.searchParams.get('sysparm_limit')), u.pathname).toBeGreaterThan(0);
  });

  it('list_portal_themes leaves the bulky css_variables to get_portal_theme', async () => {
    await executeTool(client(), 'list_portal_themes', {});
    expect(urls[0].searchParams.get('sysparm_fields')).not.toMatch(/css_variables/);
  });

  it('query_records advertises offset and marks a full page', async () => {
    expect(getCatalogTool('query_records')!.inputSchema.properties).toHaveProperty('offset');
    const page: any = await executeTool(client(), 'query_records', { table: 'incident', limit: 10, offset: 20 });
    expect(urls[0].searchParams.get('sysparm_offset')).toBe('20');
    expect(page).toMatchObject({ count: 10, has_more: true, next_offset: 30 });
    expect(page.summary).toMatch(/offset 30/);
    const partial: any = await executeTool(client(), 'query_records', { table: 'incident', limit: 50 });
    expect(partial.has_more).toBe(false);
    expect(partial.summary).toBe('Found 10 record(s) in "incident"');
  });

  it('the CMDB health dashboard counts whole classes and lists no records', async () => {
    (globalThis as any).fetch = vi.fn(async (input: any) => {
      const u = new URL(String(input));
      urls.push(u);
      return new Response(JSON.stringify({ result: { stats: { count: u.searchParams.get('sysparm_query') ? '1500' : '6000' } } }), { status: 200 });
    });
    const r: any = await executeTool(client(), 'cmdb_health_dashboard', {});
    expect(r.server_metrics).toMatchObject({ total: 6000, with_ip: 1500, ip_completeness: '25.00' });
    expect(urls.every((u) => u.pathname.startsWith('/api/now/stats/'))).toBe(true);
  });
});
