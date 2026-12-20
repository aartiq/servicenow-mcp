import { describe, it, expect, vi } from 'vitest';
import { executeCpqToolCall, getCpqToolDefinitions, applyAdjustment, parseAdjustment, parsePrice, priceValue } from '../../src/tools/cpq.js';
import { executeTool, getCatalogTool } from '../../src/tools/index.js';
import { tiersFor } from '../../src/tools/tiers.js';
import type { ServiceNowClient } from '../../src/servicenow/client.js';

const PL = 'a'.repeat(32);
const L1 = 'b'.repeat(32);
const L2 = 'c'.repeat(32);
const D1 = 'd'.repeat(32);
const L3 = 'e'.repeat(32);
const L4 = 'f'.repeat(32);

/** How the Table API returns a currency field with display values: amount in its own currency, value converted to USD. */
const cur = (code: string, amount: number, usd: number) => ({ value: String(usd), display_value: `$${usd}`, currency_display_value: `${code};${amount.toFixed(2)}` });

type Q = { table: string; query?: string; fields?: string; limit?: number };

/** A fake instance with a pricing app: tables discovered by label, one knock-on table. */
function fake(opts: { installed?: boolean; failOn?: string; listCurrency?: string; addOns?: boolean; mixed?: boolean } = {}) {
  const installed = opts.installed !== false;
  const listCurrency = opts.listCurrency ?? 'GBP';
  const lines = () => {
    const r: any[] = [
      { sys_id: L1, number: 'PLL1', top_product_offering: 'Gold bundle', product_offering: 'Gold', list_price: cur('GBP', 100, 127.97), parent_price_list_line: '' },
      { sys_id: L2, number: 'PLL2', top_product_offering: 'Silver bundle', product_offering: 'Silver', list_price: opts.mixed ? cur('EUR', 40, 43.5) : cur('GBP', 40, 51.19), parent_price_list_line: '' },
    ];
    if (opts.addOns) {
      r.push({ sys_id: L3, number: 'PLL3', top_product_offering: 'Gold bundle', product_offering: 'Battery add-on', list_price: cur('GBP', 20, 25.59), parent_price_list_line: { value: L1 } });
      r.push({ sys_id: L4, number: 'PLL4', top_product_offering: 'Gold bundle', product_offering: '4 hour add-on', list_price: cur('GBP', 50, 63.98), parent_price_list_line: { value: L1 } });
    }
    return r;
  };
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
        { element: 'top_product_offering', column_label: 'Top product offering', internal_type: 'reference', reference: 'sn_prd_pm_product_offering' },
        { element: 'product_offering', column_label: 'Product offering', internal_type: 'reference', reference: 'sn_prd_pm_product_offering' },
        { element: 'parent_price_list_line', column_label: 'Parent price list line', internal_type: 'reference', reference: 'x_pll' },
        { element: 'list_price', column_label: 'Base list price', internal_type: 'currency', reference: '' },
        { element: 'floor_price', column_label: 'Ceiling price', internal_type: 'currency', reference: '' },
      ];
    } else if (p.table === 'sys_dictionary' && q.startsWith('internal_type=reference^reference=x_pll')) {
      records = [{ name: 'x_adj', element: 'price_list_line', column_label: 'Price list line' }, { name: 'x_pll', element: 'parent_price_list_line', column_label: 'Parent price list line' }];
    } else if (p.table === 'x_pl') {
      records = [{ sys_id: PL, name: 'EMEA 2027', currency: listCurrency ? { value: listCurrency } : { value: '' } }];
    } else if (p.table === 'x_pll' && q.startsWith('parent_price_list_line')) {
      records = lines().filter((l) => l.parent_price_list_line && q.includes(l.parent_price_list_line.value));
    } else if (p.table === 'x_pll') {
      records = lines();
    } else if (p.table === 'x_adj') {
      records = [{ sys_id: D1, price_list_line: { value: L1 }, amount: cur('GBP', 10, 12.8) }];
    }
    return { count: records.length, records };
  });
  // Server-side counts: x_adj has 1 record per line set, parent_price_list_line has the add-ons.
  const runStats = vi.fn(async (table: string, o: { query?: string }) => {
    const q = o.query || '';
    if (table === 'x_adj') return [{ stats: { count: '1' } }];
    if (table === 'x_pll' && q.startsWith('parent_price_list_line')) return [{ stats: { count: String(opts.addOns ? 2 : 0) } }];
    return [{ stats: { count: '0' } }];
  });
  const updateRecord = vi.fn(async (table: string, id: string) => {
    if (opts.failOn && id === opts.failOn) throw new Error('ACL denied');
    return { sys_id: id, table };
  });
  const client = { queryRecords, updateRecord, runStats, getRecord: vi.fn() } as unknown as ServiceNowClient;
  return { client, queryRecords, updateRecord };
}

describe('price arithmetic', () => {
  it('parses currency values with and without a code', () => {
    expect(parsePrice('GBP;12.50')).toEqual({ amount: 12.5, currency: 'GBP', prefix: 'GBP;' });
    expect(parsePrice('1,200')).toEqual({ amount: 1200, currency: null, prefix: '' });
    expect(parsePrice('')).toEqual({ amount: null, currency: null, prefix: '' });
  });
  it('reads a currency field in its own currency, not the base-currency conversion', () => {
    expect(parsePrice(cur('GBP', 2400, 3071.0819))).toEqual({ amount: 2400, currency: 'GBP', prefix: 'GBP;' });
    expect(priceValue('GBP', 2520)).toBe('GBP;2520.00');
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
    // The line's own offering, not the bundle ("Top product offering") it sits under.
    expect(m).toMatchObject({ price_list_table: 'x_pl', line_table: 'x_pll', line_to_list_field: 'price_list', line_price_field: 'list_price', line_offering_field: 'product_offering' });
    expect(m.dependents).toEqual([{ table: 'x_adj', reference_field: 'price_list_line', label: 'Price list line' }, { table: 'x_pll', reference_field: 'parent_price_list_line', label: 'Parent price list line' }]);
  });

  it('previews lines, knock-on counts and named dependents without writing', async () => {
    const { client, updateRecord } = fake();
    const r = await executeCpqToolCall(client, 'cpq_preview_price_change', {
      price_list: 'EMEA 2027', adjustment: { type: 'percent', value: 10 },
      dependents: [{ table: 'x_adj', reference_field: 'price_list_line', price_field: 'amount' }],
    });
    expect(r.mode).toBe('preview');
    expect(r.line_changes.map((c: any) => [c.number, c.old, c.new])).toEqual([['PLL1', 100, 110], ['PLL2', 40, 44]]);
    expect(r.knock_on_references[0]).toEqual({ table: 'x_adj', reference_field: 'price_list_line', label: 'Price list line', records: 1 });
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
    expect(updateRecord).toHaveBeenCalledWith('x_pll', L1, { list_price: 'GBP;105.00' });
    expect(updateRecord).toHaveBeenCalledWith('x_adj', D1, { amount: 'GBP;15.00' });
    expect(r.rollback).toContainEqual({ table: 'x_pll', sys_id: L1, field: 'list_price', old: 'GBP;100.00', new: 'GBP;105.00' });
  });

  it('needs confirm=true and stops at the first failure with what was done', async () => {
    const a = fake();
    await expect(executeCpqToolCall(a.client, 'cpq_apply_price_change', { price_list: PL, adjustment: { type: 'amount', value: 5 } })).rejects.toThrow(/confirm/);
    expect(a.updateRecord).not.toHaveBeenCalled();

    const b = fake({ failOn: L2 });
    const r = await executeCpqToolCall(b.client, 'cpq_apply_price_change', { price_list: PL, adjustment: { type: 'amount', value: 5 }, confirm: true });
    expect(r.status).toBe('partial');
    expect(r.applied).toBe(1);
    expect(r.rollback).toEqual([{ table: 'x_pll', sys_id: L1, field: 'list_price', old: 'GBP;100.00', new: 'GBP;105.00' }]);
  });

  it('prices a GBP list in GBP, never in the base-currency conversion', async () => {
    const { client } = fake();
    const r = await executeCpqToolCall(client, 'cpq_preview_price_change', { price_list: PL, adjustment: { type: 'percent', value: 5 } });
    expect(r.price_list.currency).toBe('GBP');
    expect(r.line_changes.map((c: any) => [c.old, c.new, c.currency])).toEqual([[100, 105, 'GBP'], [40, 42, 'GBP']]);
  });

  it('changes each add-on line once and counts every knock-on record', async () => {
    const { client, updateRecord } = fake({ addOns: true });
    const args = { price_list: PL, adjustment: { type: 'percent', value: 5 }, dependents: [{ table: 'x_pll', reference_field: 'parent_price_list_line', price_field: 'list_price' }] };
    const p = await executeCpqToolCall(client, 'cpq_preview_price_change', args);
    expect(p.line_changes).toHaveLength(4);
    expect(p.dependent_changes).toHaveLength(0);
    expect(p.totals.already_in_line_changes).toBe(2);
    expect(p.knock_on_references.find((k: any) => k.reference_field === 'parent_price_list_line').records).toBe(2);
    const a = await executeCpqToolCall(client, 'cpq_apply_price_change', { ...args, confirm: true });
    expect(a.applied).toBe(4);
    const ids = updateRecord.mock.calls.map((c) => c[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(updateRecord).toHaveBeenCalledWith('x_pll', L3, { list_price: 'GBP;21.00' });
  });

  it('leaves a price in another currency alone and refuses a list with no currency', async () => {
    const m = fake({ mixed: true });
    const r = await executeCpqToolCall(m.client, 'cpq_preview_price_change', { price_list: PL, adjustment: { type: 'percent', value: 5 } });
    expect(r.line_changes[1]).toMatchObject({ old: null, new: null });
    expect(r.line_changes[1].note).toMatch(/EUR/);
    const n = fake({ listCurrency: '' });
    await expect(executeCpqToolCall(n.client, 'cpq_apply_price_change', { price_list: PL, adjustment: { type: 'percent', value: 5 }, confirm: true })).rejects.toThrow(/no currency/);
    expect(n.updateRecord).not.toHaveBeenCalled();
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
