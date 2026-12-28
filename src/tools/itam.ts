/**
 * IT Asset Management (ITAM) tools: hardware/software asset lifecycle.
 *
 * Tier 0 (Read):  list_assets, get_asset, list_software_licenses, get_license_compliance,
 *                  list_asset_contracts
 * Tier 1 (Write): create_asset, update_asset, retire_asset
 *
 * ServiceNow tables: alm_asset, alm_hardware, alm_license, ast_contract
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { inList, qv } from '../utils/query.js';
import { requireWrite } from '../utils/permissions.js';
import { more, queryAll, totalBehind } from '../utils/counts.js';
import { named } from '../utils/columns.js';

/** Our stage names for alm_asset.install_status, which stores a number. */
const STAGES: Record<string, { install_status: string; substatus?: string }> = {
  in_use: { install_status: '1' },
  in_maintenance: { install_status: '3' },
  in_stock: { install_status: '6', substatus: 'available' },
  retired: { install_status: '7' },
  disposed: { install_status: '7', substatus: 'disposed' },
  missing: { install_status: '8' },
  in_transit: { install_status: '9' },
};

const LICENSE_FIELDS = 'sys_id,display_name,software_model,software_model.display_name,rights,allocations_available,unlimited_license,cost,vendor,end_date,sys_updated_on';

/**
 * The counts of a license record. ServiceNow stores the rights owned and the rights still free to allocate,
 * so "in use" is the rights allocated to people and devices. Blank counts stay null, which is not zero.
 */
function licensePosition(r: any) {
  const num = (v: unknown) => (v === undefined || v === null || String(v).trim() === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const [rights, available] = [num(r.rights), num(r.allocations_available)];
  return {
    product: r['software_model.display_name'] || r.software_model || null,
    rights, available, unlimited: String(r.unlimited_license) === 'true',
    inUse: rights === null || available === null ? null : rights - available,
    expires: r.end_date || null,
  };
}

export function getItamToolDefinitions() {
  return [
    {
      name: 'list_assets',
      description: 'List IT assets with optional filtering by state, class, or assigned user',
      inputSchema: {
        type: 'object',
        properties: {
          asset_class: { type: 'string', description: 'Asset class: "alm_hardware", "alm_license", "alm_consumable"' },
          state: { type: 'string', description: 'Asset state: in_use, in_stock, in_maintenance, in_transit, retired, disposed, missing, or an install_status number' },
          assigned_to: { type: 'string', description: 'User sys_id to filter by assignee' },
          location: { type: 'string', description: 'Location name or sys_id' },
          query: { type: 'string', description: 'Additional encoded query' },
          limit: { type: 'number', description: 'Max records (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_asset',
      description: 'Get full details of an IT asset including financial and lifecycle data',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Asset sys_id' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'create_asset',
      description: 'Create a new IT asset record. **[Write]**',
      inputSchema: {
        type: 'object',
        properties: {
          display_name: { type: 'string', description: 'Asset display name' },
          asset_tag: { type: 'string', description: 'Unique asset tag' },
          model_category: { type: 'string', description: 'Category sys_id (Hardware, Software, etc.)' },
          model: { type: 'string', description: 'Model sys_id' },
          serial_number: { type: 'string', description: 'Serial number' },
          assigned_to: { type: 'string', description: 'User sys_id' },
          location: { type: 'string', description: 'Location sys_id' },
          cost: { type: 'number', description: 'Purchase cost' },
          cost_center: { type: 'string', description: 'Cost center sys_id' },
          purchase_date: { type: 'string', description: 'Purchase date (YYYY-MM-DD)' },
        },
        required: ['display_name'],
      },
    },
    {
      name: 'update_asset',
      description: 'Update fields on an IT asset record (alm_asset) by sys_id. Returns the updated record. Use track_asset_lifecycle to change the lifecycle stage, retire_asset to retire it and get_asset to read it first. Requires WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Asset sys_id' },
          fields: { type: 'object', description: 'Field values to set, for example { "assigned_to": "<user sys_id>", "location": "<location sys_id>" }' },
        },
        required: ['sys_id', 'fields'],
      },
    },
    {
      name: 'retire_asset',
      description: 'Retire an IT asset (mark as disposed/retired). **[Write]**',
      inputSchema: {
        type: 'object',
        properties: {
          sys_id: { type: 'string', description: 'Asset sys_id' },
          disposal_reason: { type: 'string', description: 'Reason for retirement' },
          disposal_date: { type: 'string', description: 'Disposal date (YYYY-MM-DD)' },
        },
        required: ['sys_id'],
      },
    },
    {
      name: 'list_software_licenses',
      description: 'List software license records with their rights, allocations and end date',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Encoded query filter' },
          limit: { type: 'number', description: 'Max records (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'get_license_compliance',
      description: 'Compare the rights owned with the rights allocated per software license (alm_license), with availability and end date. When more are allocated than owned the license is "under-licensed", with the shortfall. It does not measure installed software. Covers the first 100 licenses and gives the total. For raw records use list_software_licenses, and for licenses to reclaim get_license_optimization. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          license_sys_id: { type: 'string', description: 'sys_id of one license (default: the first 100 licenses)' },
        },
        required: [],
      },
    },
    {
      name: 'list_asset_contracts',
      description: 'List asset maintenance and support contracts',
      inputSchema: {
        type: 'object',
        properties: {
          asset_sys_id: { type: 'string', description: 'Filter by linked asset' },
          active: { type: 'boolean', description: 'Filter to active contracts (default true)' },
          limit: { type: 'number', description: 'Max records (default 25)' },
        },
        required: [],
      },
    },
    {
      name: 'track_asset_lifecycle',
      description: 'Move an asset (alm_asset) to a new lifecycle stage by setting its install status and substatus: in_stock, in_use, in_maintenance, retired, disposed, missing or in_transit, with optional work notes. Finds the asset by asset tag or sys_id. Returns the updated asset. Use retire_asset to retire with retirement details, update_asset for other fields and get_asset to check the current state. Requires WRITE_ENABLED=true.',
      inputSchema: {
        type: 'object',
        properties: {
          asset_id: { type: 'string', description: 'Asset tag or sys_id' },
          new_stage: { type: 'string', description: 'Lifecycle stage: in_stock, in_use, in_maintenance, retired, disposed, missing or in_transit' },
          notes: { type: 'string', description: 'Transition notes, added as a work note' },
        },
        required: ['asset_id', 'new_stage'],
      },
    },
    {
      name: 'get_license_optimization',
      description: 'Analyze software license usage and recommend optimizations',
      inputSchema: {
        type: 'object',
        properties: {
          software_name: { type: 'string', description: 'Optional filter by software name' },
          threshold_pct: { type: 'number', description: 'Usage threshold percentage (default: 80)' },
        },
        required: [],
      },
    },
  ];
}

export async function executeItamToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>
): Promise<any> {
  switch (name) {
    case 'list_assets': {
      let query = '';
      if (args.state) {
        const stage = STAGES[String(args.state).toLowerCase()];
        query = `install_status=${qv(stage?.install_status ?? args.state)}${stage?.substatus === 'disposed' ? '^substatus=disposed' : ''}`;
      }
      if (args.assigned_to) query = query ? `${query}^assigned_to=${qv(args.assigned_to)}` : `assigned_to=${qv(args.assigned_to)}`;
      if (args.location) query = query ? `${query}^locationLIKE${qv(args.location)}` : `locationLIKE${qv(args.location)}`;
      if (args.query) query = query ? `${query}^${args.query}` : args.query;
      const table = args.asset_class || 'alm_asset';
      const resp = await client.queryRecords({
        table,
        query: query || undefined,
        limit: args.limit || 25,
        fields: 'sys_id,display_name,asset_tag,serial_number,install_status,assigned_to,location,cost,purchase_date,sys_updated_on',
      });
      return { count: resp.count, ...more(resp), assets: resp.records };
    }

    case 'get_asset': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      const result = await client.getRecord('alm_asset', args.sys_id);
      return result;
    }

    case 'create_asset': {
      if (!args.display_name) throw new ServiceNowError('display_name is required', 'INVALID_REQUEST');
      requireWrite();
      const payload: Record<string, any> = { display_name: args.display_name };
      const fields = ['asset_tag', 'model_category', 'model', 'serial_number', 'assigned_to', 'location', 'cost', 'cost_center', 'purchase_date'];
      for (const f of fields) { if (args[f] !== undefined) payload[f] = args[f]; }
      const result = await client.createRecord('alm_asset', payload);
      return { action: 'created', display_name: args.display_name, ...result };
    }

    case 'update_asset': {
      if (!args.sys_id || !args.fields) throw new ServiceNowError('sys_id and fields are required', 'INVALID_REQUEST');
      requireWrite();
      const result = await client.updateRecord('alm_asset', args.sys_id, args.fields);
      return { action: 'updated', sys_id: args.sys_id, ...result };
    }

    case 'retire_asset': {
      if (!args.sys_id) throw new ServiceNowError('sys_id is required', 'INVALID_REQUEST');
      requireWrite();
      // alm_asset.install_status is an integer choice: 7 = Retired. There is no disposal_date
      // column; the retirement date is retirement_date (and retired).
      const payload: Record<string, any> = { install_status: '7' };
      if (args.disposal_reason) payload.disposal_reason = args.disposal_reason;
      const retiredOn = args.disposal_date || new Date().toISOString().slice(0, 10);
      payload.retirement_date = retiredOn;
      payload.retired = retiredOn;
      const result = await client.updateRecord('alm_asset', args.sys_id, payload);
      return { action: 'retired', sys_id: args.sys_id, ...result };
    }

    case 'list_software_licenses': {
      const resp = await client.queryRecords({
        table: 'alm_license',
        query: args.query || undefined,
        limit: args.limit || 25,
        fields: LICENSE_FIELDS,
      });
      const licenses = named(resp.records, { license_count: 'rights', license_available: 'allocations_available', expiry_date: 'end_date' })
        .map(({ 'software_model.display_name': _name, ...r }, i) => ({ ...r, license_inuse: licensePosition(resp.records[i]).inUse, product: licensePosition(resp.records[i]).product }));
      return { count: resp.count, ...more(resp), licenses };
    }

    case 'get_license_compliance': {
      const query = args.license_sys_id ? `sys_id=${qv(args.license_sys_id)}` : undefined;
      const resp = await client.queryRecords({
        table: 'alm_license',
        query,
        limit: args.license_sys_id ? 1 : 100,
        fields: LICENSE_FIELDS,
      });
      const summary = resp.records.map((r: any) => {
        const p = licensePosition(r);
        // Blank counts mean the entitlement was never filled in: that is not the same as compliant.
        const verdict = p.unlimited ? { compliance: 'compliant', unlimited: true }
          : p.rights === null || p.inUse === null ? { compliance: 'unknown' }
            : p.inUse <= p.rights ? { compliance: 'compliant' } : { compliance: 'under-licensed', shortfall: p.inUse - p.rights };
        return { license: r.display_name, product: p.product, purchased: p.rights, in_use: p.inUse, available: p.available, ...verdict, expires: p.expires };
      });
      const total = args.license_sys_id ? resp.count : await totalBehind(client, 'alm_license', '', resp, 100);
      return {
        count: resp.count, ...more(resp), compliance_report: summary,
        ...(total !== resp.count ? { total_licenses: total, note: `Only the first ${resp.count} of ${total} licenses are in this report. Pass license_sys_id to check another one.` } : {}),
      };
    }

    case 'list_asset_contracts': {
      let query = args.active !== false ? 'active=true' : '';
      if (args.asset_sys_id) {
        // Contracts and assets are linked in their own table. "removed" is set when an asset leaves the contract.
        const links = await queryAll(client, { table: 'clm_m2m_contract_asset', query: `asset=${qv(args.asset_sys_id)}^removedISEMPTY`, fields: 'contract' }, 1000);
        const contracts = [...new Set(links.records.map((r) => String(r.contract || '')).filter(Boolean))];
        if (!contracts.length) return { count: 0, has_more: false, contracts: [], note: 'No contract covers this asset.' };
        query = [query, inList('sys_id', contracts.slice(0, 100))].filter(Boolean).join('^');
      }
      const resp = await client.queryRecords({
        table: 'ast_contract',
        query: query || undefined,
        limit: args.limit || 25,
        fields: 'sys_id,number,short_description,vendor,starts,ends,total_cost,active,sys_updated_on',
      });
      return { count: resp.count, ...more(resp), contracts: named(resp.records, { start_date: 'starts', end_date: 'ends', cost: 'total_cost' }) };
    }

    case 'track_asset_lifecycle': {
      if (!args.asset_id || !args.new_stage)
        throw new ServiceNowError('asset_id and new_stage are required', 'INVALID_REQUEST');
      requireWrite();
      const stage = STAGES[String(args.new_stage).toLowerCase()] ?? (/^\d+$/.test(String(args.new_stage)) ? { install_status: String(args.new_stage) } : null);
      if (!stage) throw new ServiceNowError(`Unknown stage "${args.new_stage}". Use one of: ${Object.keys(STAGES).join(', ')}.`, 'INVALID_REQUEST');
      let sysId = args.asset_id;
      if (!/^[0-9a-f]{32}$/i.test(args.asset_id)) {
        const resp = await client.queryRecords({ table: 'alm_asset', query: `asset_tag=${qv(args.asset_id)}^ORsys_id=${qv(args.asset_id)}`, limit: 1 });
        if (resp.count === 0) throw new ServiceNowError(`Asset not found: ${args.asset_id}`, 'NOT_FOUND');
        sysId = resp.records[0].sys_id;
      }
      const update: Record<string, any> = { install_status: stage.install_status };
      if (stage.substatus) update.substatus = stage.substatus;
      if (args.notes) update.work_notes = args.notes;
      const result = await client.updateRecord('alm_asset', sysId, update);
      return { action: 'lifecycle_updated', sys_id: sysId, new_stage: args.new_stage, ...result };
    }

    case 'get_license_optimization': {
      const threshold = args.threshold_pct || 80;
      let query = '';
      if (args.software_name) query = `display_nameLIKE${qv(args.software_name)}`;
      const resp = await client.queryRecords({
        table: 'alm_license',
        query: query || undefined,
        limit: 100,
        fields: LICENSE_FIELDS,
      });
      const recommendations = resp.records.map((r: any) => {
        const { product, rights: total, inUse, available, unlimited, expires } = licensePosition(r);
        // Without a license count there is no share to work out, and an unlimited license has none.
        const usagePct = !unlimited && total && inUse !== null ? Math.round((inUse / total) * 100) : null;
        let recommendation = unlimited ? 'optimal: unlimited license' : usagePct === null ? 'unknown: rights or allocations are not recorded' : 'optimal';
        if (usagePct !== null && usagePct < threshold) recommendation = 'underutilized: consider reducing licenses';
        if (!unlimited && total !== null && inUse !== null && inUse > total) recommendation = 'over-allocated: purchase additional licenses';
        return {
          license: r.display_name,
          product,
          total,
          in_use: inUse,
          available,
          usage_pct: usagePct,
          cost: r.cost,
          expires,
          recommendation,
        };
      });
      const underutilized = recommendations.filter((r: any) => r.recommendation.startsWith('underutilized'));
      const overAllocated = recommendations.filter((r: any) => r.recommendation.startsWith('over-allocated'));
      const total = await totalBehind(client, 'alm_license', query, resp, 100);
      return {
        total_licenses: total,
        ...(total !== resp.count ? { licenses_checked: resp.count, note: `Only the first ${resp.count} of ${total} licenses were checked, so the counts below cover those. Narrow with software_name.` } : {}),
        threshold_pct: threshold,
        underutilized_count: underutilized.length,
        over_allocated_count: overAllocated.length,
        recommendations,
      };
    }

    default:
      return null;
  }
}
