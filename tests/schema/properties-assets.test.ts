/** System properties and assets read the columns ServiceNow has. */
import { describe, it, expect } from 'vitest';
import { allTiers, id, tool, X } from './harness.js';

allTiers();

describe('system properties', () => {
  const tables = {
    sys_properties: [
      { sys_id: id(1), name: 'mail.host', value: 'a', type: 'string', is_private: 'true' },
      { sys_id: id(2), name: 'ui.theme', value: 'b', type: 'string', is_private: 'false' },
    ],
    sys_properties_category_m2m: [{ sys_id: id(9), property: id(1), 'category.name': 'Email', 'category.title': 'Email settings' }],
    sys_audit: [
      { tablename: 'sys_properties', fieldname: 'value', documentkey: id(1), oldvalue: 'z', newvalue: 'a', sys_created_on: '2026-01-01 00:00:00' },
      { tablename: 'sys_properties', fieldname: 'value', documentkey: id(2), oldvalue: 'y', newvalue: 'b', sys_created_on: '2026-01-02 00:00:00' },
    ],
  };
  it.each(['Email', 'Email settings'])('filters on the category "%s" through its link table', async (category) => {
    const { r } = await tool('list_system_properties', { category }, tables);
    expect(r.properties).toMatchObject([{ name: 'mail.host', category: 'Email' }]);
    expect((await tool('export_properties', { category }, tables)).r.properties).toEqual({ 'mail.host': 'a' });
  });
  it('says so when no property has the category', async () => {
    const { r } = await tool('list_system_properties', { category: 'Nope' }, tables);
    expect(r).toMatchObject({ count: 0, properties: [] });
    expect(r.note).toContain('Nope');
  });
  it('get_system_property and search_system_properties return the category and the private flag', async () => {
    expect((await tool('get_system_property', { name: 'mail.host' }, tables)).r).toMatchObject({ private: 'true', category: 'Email' });
    expect((await tool('search_system_properties', { search: 'ui' }, tables)).r.results).toMatchObject([{ name: 'ui.theme', category: null }]);
  });
  it('get_property_history returns the history of that property only', async () => {
    expect((await tool('get_property_history', { name: 'mail.host' }, tables)).r.history).toMatchObject([{ newvalue: 'a' }]);
    expect((await tool('get_property_history', { name: 'no.such' }, tables)).r).toMatchObject({ count: 0, note: expect.stringContaining('exact name') });
  });
});

describe('assets, licences and contracts', () => {
  it('reads owned, free and allocated rights, the product and the end date', async () => {
    const alm_license = [
      { sys_id: id(1), display_name: 'CAD', rights: '10', allocations_available: '3', software_model: X, 'software_model.display_name': 'Acme CAD', end_date: '2027-01-01' },
      { sys_id: id(2), display_name: 'Blank', rights: '', allocations_available: '' },
      { sys_id: id(3), display_name: 'Site', rights: '0', allocations_available: '-5', unlimited_license: 'true' },
    ];
    expect((await tool('list_software_licenses', {}, { alm_license })).r.licenses[0]).toMatchObject({ license_count: '10', license_available: '3', license_inuse: 7, product: 'Acme CAD', expiry_date: '2027-01-01' });
    expect((await tool('get_license_compliance', {}, { alm_license })).r.compliance_report).toMatchObject([
      { purchased: 10, in_use: 7, compliance: 'compliant', expires: '2027-01-01' }, { in_use: null, compliance: 'unknown' }, { compliance: 'compliant', unlimited: true },
    ]);
    expect((await tool('get_license_optimization', {}, { alm_license })).r.recommendations.map((x: any) => x.usage_pct)).toEqual([70, null, null]);
  });
  it('list_asset_contracts finds the contracts of one asset', async () => {
    const tables = {
      ast_contract: [{ sys_id: id(1), number: 'C1', active: 'true', starts: '2026-01-01', ends: '2027-01-01', total_cost: '5' }, { sys_id: id(2), number: 'C2', active: 'true' }],
      clm_m2m_contract_asset: [{ sys_id: id(3), asset: X, contract: id(1), removed: '' }, { sys_id: id(4), asset: X, contract: id(2), removed: '2026-02-01' }],
    };
    expect((await tool('list_asset_contracts', { asset_sys_id: X }, tables)).r.contracts).toMatchObject([{ number: 'C1', start_date: '2026-01-01', end_date: '2027-01-01', cost: '5' }]);
    expect((await tool('list_asset_contracts', { asset_sys_id: id(8) }, tables)).r).toMatchObject({ count: 0, note: expect.any(String) });
  });
  it('list_assets and track_asset_lifecycle turn stage names into stored values', async () => {
    const alm_asset = [{ sys_id: X, install_status: '1' }, { sys_id: id(2), install_status: '7' }];
    expect((await tool('list_assets', { state: 'in_use' }, { alm_asset })).r.count).toBe(1);
    await expect(tool('track_asset_lifecycle', { asset_id: X, new_stage: 'lost in space' }, { alm_asset })).rejects.toThrow(/Unknown stage/);
  });
});
