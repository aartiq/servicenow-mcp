import { describe, it, expect } from 'vitest';
import { parseChangeArg, DATA_PLANS } from '../../src/direct/data-plans.js';

describe('price change argument', () => {
  it('reads percent, amount and set forms', () => {
    expect(parseChangeArg('+5%')).toEqual({ type: 'percent', value: 5 });
    expect(parseChangeArg('-2.5')).toEqual({ type: 'amount', value: -2.5 });
    expect(parseChangeArg('=99')).toEqual({ type: 'set', value: 99 });
    expect(parseChangeArg('set 120')).toEqual({ type: 'set', value: 120 });
    expect(parseChangeArg(undefined)).toEqual({ type: 'percent', value: 0 });
  });
});

describe('plans for the field service and price book skills', () => {
  it('fsm-triage always checks availability and parts', () => {
    const keys = DATA_PLANS['fsm-triage'].map((s) => s.key);
    expect(keys).toContain('technician_availability');
    expect(keys).toContain('parts_shortfall');
    const avail = DATA_PLANS['fsm-triage'].find((s) => s.key === 'technician_availability') as any;
    expect(avail.args({ args: {} })).toEqual({ group: undefined, hours: 24 });
  });
  it('cpq-price-book-change runs the preview when a price list is given', () => {
    const step = DATA_PLANS['cpq-price-book-change'].find((s) => s.key === 'price_change_preview') as any;
    expect(step.tool).toBe('cpq_preview_price_change');
    expect(step.args({ args: { price_list: 'Acme UK', change: '+5%' } })).toMatchObject({ price_list: 'Acme UK', adjustment: { type: 'percent', value: 5 } });
    expect(step.args({ args: {} })).toBeNull();
  });
});
