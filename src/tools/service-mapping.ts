/**
 * Service Mapping / application-service tools: parity with ServiceNow's first-party
 * CMDB (Service Mapping) MCP server. Read: Tier 0. Create: Tier 1 (WRITE_ENABLED=true).
 *
 * Tables:
 *   cmdb_ci_service_auto: discovered application services
 *   svc_ci_assoc: CI ↔ application-service membership
 *   cmdb_rel_ci: CI relationships
 *   cmdb_class_info: CMDB class metadata (for class suggestion)
 */
import type { ServiceNowClient } from '../servicenow/client.js';
import { ServiceNowError } from '../utils/errors.js';
import { inList, qv } from '../utils/query.js';
import { more, queryIn } from '../utils/counts.js';

export function getServiceMappingToolDefinitions() {
  return [
    {
      name: 'list_application_services',
      description: 'List discovered application services (cmdb_ci_service_auto), optionally by name or operational status. Parity with ServiceNow get_all_application_service_names',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search application services by name' },
          operational_status: { type: 'string', description: 'Filter by operational_status value' },
          limit: { type: 'number', description: 'Max records (default 50)' },
        },
        required: [],
      },
    },
    {
      name: 'cmdb_services_for_ci',
      description: 'Find the services that one CI supports, from service maps (svc_ci_assoc) and by walking up to three levels of CI relationships. Each result says how it was found. For everything affected by a failure, not only services, use cmdb_impact_analysis. For the reverse, a service and its CIs, use service_mapping_summary. Read-only.',
      inputSchema: {
        type: 'object',
        properties: {
          ci: { type: 'string', description: 'CI sys_id. Give this or ci_name' },
          ci_name: { type: 'string', description: 'Exact CI name. The first match is used, so prefer ci when names repeat' },
          limit: { type: 'number', description: 'Max service map rows to read (default 50)' },
        },
        required: [],
      },
    },
    {
      name: 'cmdb_find_unmapped_cis',
      description: 'Find operational CIs that have relationships but belong to no application service (mapping gaps). Parity with ServiceNow get_unmapped_topology',
      inputSchema: {
        type: 'object',
        properties: {
          ci_class: { type: 'string', description: 'Restrict to a CI class/table (e.g. cmdb_ci_server)' },
          limit: { type: 'number', description: 'Max CIs to scan/return (default 100)' },
        },
        required: [],
      },
    },
    {
      name: 'suggest_ci_class',
      description: 'Suggest the correct CMDB CI class for a keyword before creating a CI, by table name, label or class description. Parity with ServiceNow Get_SimilarCI_Classes',
      inputSchema: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: 'Device/technology keyword, e.g. "linux server", "load balancer"' },
          limit: { type: 'number', description: 'Max classes to return (default 10)' },
        },
        required: ['keyword'],
      },
    },
  ];
}

export async function executeServiceMappingToolCall(
  client: ServiceNowClient,
  name: string,
  args: Record<string, any>,
): Promise<any> {
  switch (name) {
    case 'list_application_services': {
      const parts: string[] = [];
      if (args.operational_status) parts.push(`operational_status=${qv(args.operational_status)}`);
      if (args.query) parts.push(`nameCONTAINS${qv(args.query)}`);
      return await client.queryRecords({
        table: 'cmdb_ci_service_auto',
        query: parts.join('^'),
        fields: 'name,sys_id,operational_status,service_classification,busines_criticality,short_description',
        limit: args.limit ?? 50,
      });
    }
    case 'cmdb_services_for_ci': {
      let ciId = args.ci;
      if (!ciId && args.ci_name) {
        const r = await client.queryRecords({ table: 'cmdb_ci', query: `name=${qv(args.ci_name)}`, limit: 1 });
        if (r.count === 0) throw new ServiceNowError(`CI not found: ${args.ci_name}`, 'NOT_FOUND');
        ciId = (r.records[0] as any).sys_id;
      }
      if (!ciId) throw new ServiceNowError('ci or ci_name is required', 'INVALID_REQUEST');
      const assoc = await client.queryRecords({
        table: 'svc_ci_assoc',
        query: `ci_id=${qv(ciId, 'ci')}`,
        fields: 'service_id,service_id.name,ci_id,ci_id.name',
        limit: args.limit ?? 50,
      });
      const services: any[] = (assoc as any).records.map((r: any) => ({ cmdb_ci_service: r.service_id, 'cmdb_ci_service.name': r['service_id.name'], ci_id: r.ci_id, 'ci_id.name': r['ci_id.name'], via: 'service map (svc_ci_assoc)' }));
      // Many CMDBs model services with plain relationships rather than service maps: walk up from the CI
      // (parents depend on children) and keep the service CIs found within three hops.
      const ref = (v: any) => (v && typeof v === 'object' ? v.value : v) as string;
      const known = new Set(services.map((r) => ref(r.cmdb_ci_service)));
      const notes: string[] = [];
      let frontier = [String(ciId)];
      const visited = new Set(frontier);
      for (let hop = 1; hop <= 3 && frontier.length; hop++) {
        const rels = await client.queryRecords({
          table: 'cmdb_rel_ci',
          query: `childIN${frontier.join(',')}`,
          fields: 'parent,parent.name,parent.sys_class_name',
          limit: 200,
        }).catch((err: unknown) => {
          notes.push(`CI relationships (cmdb_rel_ci) could not be read, so services that depend on this CI may be missing: ${(err instanceof Error ? err.message : String(err)).split('\n')[0]}`);
          return { records: [] as any[] };
        });
        frontier = [];
        for (const r of (rels as any).records) {
          const id = ref(r.parent);
          if (!id || visited.has(id)) continue;
          visited.add(id); frontier.push(id);
          const cls = String(ref(r['parent.sys_class_name']) || '');
          if ((/^cmdb_ci_service/.test(cls) || cls === 'service_offering') && !known.has(id)) {
            known.add(id);
            services.push({ cmdb_ci_service: id, 'cmdb_ci_service.name': ref(r['parent.name']), class: cls, via: `CI relationships (${hop} hop${hop > 1 ? 's' : ''})` });
          }
        }
      }
      return { ci: ciId, services, count: services.length, ...(notes.length ? { notes } : {}), note: 'Services this CI belongs to (service map) or that depend on it through CI relationships.' };
    }
    case 'cmdb_find_unmapped_cis': {
      const limit = args.limit ?? 100;
      const ciQuery = ['operational_status=1'];
      if (args.ci_class) ciQuery.push(`sys_class_name=${qv(args.ci_class)}`);
      const cis = await client.queryRecords({ table: 'cmdb_ci', query: ciQuery.join('^'), fields: 'sys_id,name,sys_class_name', limit });
      const ciIds = (cis.records as any[]).map((c) => c.sys_id);
      if (ciIds.length === 0) return { unmapped: [], count: 0, note: 'No operational CIs matched.' };
      // Which of these CIs are already members of an application service?
      // A refused read must not look like "in no service": only a missing table means there are no maps.
      const notes: string[] = [];
      const assoc = await queryIn(client, { table: 'svc_ci_assoc', fields: 'ci_id' }, 'ci_id', ciIds, 50_000).catch((err: unknown) => {
        if (!/invalid table/i.test(err instanceof Error ? err.message : String(err))) throw err;
        notes.push('Service maps (svc_ci_assoc) are not installed on this instance, so every related CI counts as unmapped.');
        return { records: [] as any[], truncated: false };
      });
      const mapped = new Set(assoc.records.map((r: any) => (r.ci_id && typeof r.ci_id === 'object' ? r.ci_id.value : r.ci_id)));
      // Keep only CIs that have at least one relationship (i.e. real topology, just unmapped).
      const [asParent, asChild] = await Promise.all((['parent', 'child'] as const).map((k) => queryIn(client, { table: 'cmdb_rel_ci', fields: 'parent,child' }, k, ciIds, 50_000)));
      if (assoc.truncated || asParent!.truncated || asChild!.truncated) notes.push('There are more memberships or relationships than were read, so this list is partial. Lower limit or narrow with ci_class.');
      const related = new Set<string>();
      for (const r of [...asParent!.records, ...asChild!.records]) {
        for (const k of ['parent', 'child']) { const v = r[k] && typeof r[k] === 'object' ? r[k].value : r[k]; if (v) related.add(v); }
      }
      const unmapped = (cis.records as any[]).filter((c) => !mapped.has(c.sys_id) && related.has(c.sys_id));
      return {
        scanned: ciIds.length,
        count: unmapped.length,
        unmapped,
        ...(notes.length ? { notes } : {}),
        note: 'Operational CIs with relationships (cmdb_rel_ci) but no application-service membership (svc_ci_assoc). Approximated via Table API; ServiceNow also factors observed TCP traffic.',
      };
    }
    case 'suggest_ci_class': {
      if (!args.keyword) throw new ServiceNowError('keyword is required', 'INVALID_REQUEST');
      const kw = String(args.keyword).trim();
      const limit = args.limit ?? 10;
      // Class names and labels live on the table itself. cmdb_class_info only adds a description.
      const classes = (query: string) => client.queryRecords({ table: 'sys_db_object', query: `nameSTARTSWITHcmdb_ci^${query}`, fields: 'name,label,super_class,sys_id', limit });
      const info = (query: string) => client.queryRecords({ table: 'cmdb_class_info', query, fields: 'class,description', limit: 200 }).catch(() => ({ records: [] as any[] }));
      let resp = await classes(`labelLIKE${qv(kw)}^ORnameLIKE${qv(kw.toLowerCase().replace(/\s+/g, '_'))}`);
      if (!resp.records.length) {
        const described = (await info(`descriptionLIKE${qv(kw)}`)).records.map((r: any) => String(r.class || '')).filter(Boolean);
        if (described.length) resp = await classes(inList('name', described.slice(0, 80)));
      }
      const about = new Map(resp.records.length
        ? (await info(inList('class', resp.records.map((r: any) => r.name)))).records.map((r: any) => [String(r.class), r.description]) : []);
      const suggested = resp.records.map((r: any) => ({ ...r, description: about.get(String(r.name)) || null }));
      return { keyword: kw, suggested_classes: suggested, count: resp.count, ...more(resp), note: 'Use the class "name" as the table for create_record. Check required attributes with get_table_schema.' };
    }
    default:
      return null;
  }
}
