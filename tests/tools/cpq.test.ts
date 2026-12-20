import { describe, it, expect, vi } from 'vitest';
import { executeCpqToolCall, getCpqToolDefinitions, applyAdjustment, parseAdjustment, parsePrice } from '../../src/tools/cpq.js';
import { executeTool, getCatalogTool } from '../../src/tools/index.js';
import { tiersFor } from '../../src/tools/tiers.js';
import type { ServiceNowClient } from '../../src/servicenow/client.js';

const PL = 'a'.repeat(32);
const L1 = 'b'.repeat(32);
const L2 = 'c'.repeat(32);
const D1 = 'd'.repeat(32);

type Q = { table: string; query?: string; fields?: string; limit?: number };

/** A fake instance with a pricing app: tables discovered by label, one knock-on table. */
function fake(opts: { installed?: boolean; failOn?: string } = {}) {
  const installed = opts.installed !== false;
  const queryRecords = vi.fn(async (p: Q) => {
    const q = p.query || '';
    let records: any[] = [];
    if (p.table === 'sys_db_object' && q.startsWith('sys_scope.scope=')) {
      records = installed ? [{ name: 'x_pl', label: 'Price List' }, { name: 'x_pll', label: 'Price List Line' }, { name: 'x_adj', label: 'Price Adjustment' }] : [];
    } else if (p.table === 'sys_db_object') {
      records = installed ? [{ name: 'x' }] : [];
    } else if (p.table === 'sys_dictionary' && q.startsWith('name=x_pll')) {
      records = [
        { element: 'price_list', column_label: 'Price List', internal_type: 'reference', reference: 'x_pl' },
        { element: 'product_offering', column_label: 'Product Offering', internal_type: 'reference', reference: 'sn_prd_pm_product_offering' },
        { element: 'list_price', column_label: 'Base list price', internal_type: 'currency', reference: '' },
        { element: 'floor_price', column_label: 'Ceiling price', internal_type: 'currency', reference: '' },
      ];
    } else if (p.table === 'sys_dictionary' && q.startsWith('internal_type=reference^reference=x_pll')) {
      records = [{ name: 'x_adj', element: 'price_list_line', column_label: 'Price list line' }];
    } else if (p.table === 'x_pl') {
      records = [{ sys_id: PL, name: 'EMEA 2027' }];
    } else if (p.table === 'x_pll') {
      records = [
        { sys_id: L1, number: 'PLL1', product_offering: 'Gold', list_price: 'GBP;100' },
        { sys_id: L2, number: 'PLL2', product_offering: 'Silver', list_price: 'GBP;40' },
      ];
    } else if (p.table === 'x_adj') {
      records = [{ sys_id: D1, price_list_line: L1, amount: '10' }];
    }
    return { count: records.length, records };
  });
  const updateRecord = vi.fn(async (table: string, id: string) => {
    if (opts.failOn && id === opts.failOn) throw new Error('ACL denied');
    return { sys_id: id, table };
  });
  const client = { queryRecords, updateRecord, getRecord: vi.fn() } as unknown as ServiceNowClient;
  return { client, queryRecords, updateRecord };
}

describe('price arithmetic', () => {
  it('parses currency values with and without a code', () => {
    expect(parsePrice('GBP;12.50')).toEqual({ amount: 12.5, prefix: 'GBP;' });
    expect(parsePrice('1,200')).toEqual({ amount: 1200, prefix: '' });
    expect(parsePrice('')).toEqual({ amount: null, prefix: '' });
  });
  it('applies percent, amount and set, rounded to pennies', () => {
    expect(applyAdjustment(100, { type: 'percent', value: 5 })).toBe(105);
    expect(applyAdjustment(9.99, { type: 'percent', value: 3.3 })).toBe(10.32);
    expect(applyAdjustment(40, { type: 'amount', value: -2.5 })).toBe(37.5);
    expect(applyAdjustment(40, { type: 'set', value: 99 })).toBe(99);
  });
  it('rejects unsafe adjustments', () => {
    expect(() => parseAdjustment({ type: 'percent', value: -100 })).toThrow();
    expect(() => parseAdjustment({ type: 'set', value: -1 })).toThrow();
    expect(() => parseAdjustment({ type: 'double', value: 2 })).toThrow();
    expect(() => parseAdjustment({ type: 'amount', value: 'x' })).toThrow();
  });
});

describe('CPQ tools', () => {
  it('defines four reads and one write', () => {
    const names = getCpqToolDefinitions().map((d) => d.name);
    expect(names).toEqual(['cpq_pricing_model', 'cpq_list_price_lists', 'cpq_get_price_list', 'cpq_preview_price_change', 'cpq_apply_price_change']);
    for (const n of names) {
      const write = n === 'cpq_apply_price_change';
      expect((getCatalogTool(n)?.annotations as any).readOnlyHint, n).toBe(!write);
      expect(tiersFor(n), n).toEqual(write ? ['write'] : ['read']);
    }
  });

  it('answers not_installed when there is no pricing app', async () => {
    const { client } = fake({ installed: false });
    expect((await executeCpqToolCall(client, 'cpq_pricing_model', {})).status).toBe('not_installed');
  });

  it('discovers the tables, price field and knock-on references from the dictionary', async () => {
    const { client } = fake();
    const m = await executeCpqToolCall(client, 'cpq_pricing_model', {});
    expect(m).toMatchObject({ price_list_table: 'x_pl', line_table: 'x_pll', line_to_list_field: 'price_list', line_price_field: 'list_price', line_offering_field: 'product_offering' });
    expect(m.dependents).toEqual([{ table: 'x_adj', reference_field: 'price_list_line', label: 'Price list line' }]);
  });

  it('previews lines, knock-on counts and named dependents without writing', async () => {
    const { client, updateRecord } = fake();
    const r = await executeCpqToolCall(client, 'cpq_preview_price_change', {
      price_list: 'EMEA 2027', adjustment: { type: 'percent', value: 10 },
      dependents: [{ table: 'x_adj', reference_field: 'price_list_line', price_field: 'amount' }],
    });
    expect(r.mode).toBe('preview');
    expect(r.line_changes.map((c: any) => [c.number, c.old, c.new])).toEqual([['PLL1', 100, 110], ['PLL2', 40, 44]]);
    expect(r.knock_on_references).toEqual([{ table: 'x_adj', reference_field: 'price_list_line', label: 'Price list line', records: 1 }]);
    expect(r.dependent_changes[0]).toMatchObject({ table: 'x_adj', sys_id: D1, old: 10, new: 11 });
    expect(updateRecord).not.toHaveBeenCalled();
  });

  it('keeps a dependent in proportion when the line price is set', async () => {
    const { client } = fake();
    const r = await executeCpqToolCall(client, 'cpq_preview_price_change', {
      price_list: PL, adjustment: { type: 'set', value: 150 },
      dependents: [{ table: 'x_adj', reference_field: 'price_list_line', price_field: 'amount' }],
    });
    expect(r.dependent_changes[0].new).toBe(15);
  });

  it('refuses table and field names that are not plain identifiers', async () => {
    const { client } = fake();
    await expect(executeCpqToolCall(client, 'cpq_preview_price_change', {
      price_list: PL, adjustment: { type: 'amount', value: 1 }, dependents: [{ table: 'x_adj^ORactive=true', reference_field: 'a', price_field: 'b' }],
    })).rejects.toThrow(/table name/);
  });

  it('applies lines and dependents with the currency code kept, and returns a rollback list', async () => {
    const { client, updateRecord } = fake();
    const r = await executeCpqToolCall(client, 'cpq_apply_price_change', {
      price_list: PL, adjustment: { type: 'amount', value: 5 }, confirm: true,
      dependents: [{ table: 'x_adj', reference_field: 'price_list_line', price_field: 'amount' }],
    });
    expect(r.status).toBe('applied');
    expect(r.applied).toBe(3);
    expect(updateRecord).toHaveBeenCalledWith('x_pll', L1, { list_price: 'GBP;105' });
    expect(updateRecord).toHaveBeenCalledWith('x_adj', D1, { amount: '15' });
    expect(r.rollback).toContainEqual({ table: 'x_pll', sys_id: L1, field: 'list_price', old: 'GBP;100', new: 'GBP;105' });
  });

  it('needs confirm=true and stops at the first failure with what was done', async () => {
    const a = fake();
    await expect(executeCpqToolCall(a.client, 'cpq_apply_price_change', { price_list: PL, adjustment: { type: 'amount', value: 5 } })).rejects.toThrow(/confirm/);
    expect(a.updateRecord).not.toHaveBeenCalled();

    const b = fake({ failOn: L2 });
    const r = await executeCpqToolCall(b.client, 'cpq_apply_price_change', { price_list: PL, adjustment: { type: 'amount', value: 5 }, confirm: true });
    expect(r.status).toBe('partial');
    expect(r.applied).toBe(1);
    expect(r.rollback).toEqual([{ table: 'x_pll', sys_id: L1, field: 'list_price', old: 'GBP;100', new: 'GBP;105' }]);
  });

  it('the apply tool is refused by the gate without WRITE_ENABLED', async () => {
    const prev = process.env.WRITE_ENABLED;
    delete process.env.WRITE_ENABLED;
    try {
      const { client, updateRecord } = fake();
      await expect(executeTool(client, 'cpq_apply_price_change', { price_list: PL, adjustment: { type: 'amount', value: 5 }, confirm: true })).rejects.toThrow(/WRITE_ENABLED/);
      expect(updateRecord).not.toHaveBeenCalled();
    } finally {
      if (prev !== undefined) process.env.WRITE_ENABLED = prev;
    }
  });
});
