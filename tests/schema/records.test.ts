/** Agile, GRC, DevOps, portal and Virtual Agent tools use the columns and link tables ServiceNow has. */
import { describe, it, expect } from 'vitest';
import { allTiers, id, tool, X } from './harness.js';

allTiers();
const names = (rows: any[]) => rows.map((r) => r.name ?? r.title ?? r.short_description);

describe('epics', () => {
  it('list_epics finds the epics under a project', async () => {
    const rm_epic = [{ sys_id: id(1), short_description: 'A', parent: X, top_task: '' }, { sys_id: id(2), short_description: 'B', parent: id(7), top_task: X }, { sys_id: id(3), short_description: 'C', parent: '', top_task: '' }];
    expect(names((await tool('list_epics', { project: X }, { rm_epic })).r.epics)).toEqual(['A', 'B']);
  });
  it('create_epic saves the project as the parent', async () => {
    const f = await tool('create_epic', { short_description: 'A', project: X }, { rm_epic: [] });
    expect(f.writes[0]!.body).toMatchObject({ short_description: 'A', parent: X });
    expect(f.writes[0]!.body).not.toHaveProperty('project');
  });
});

describe('list_grc_controls', () => {
  const tables = {
    sn_compliance_control: [{ sys_id: id(1), name: 'A', state: 'monitor', status: 'compliant' }, { sys_id: id(2), name: 'B', state: 'monitor', status: 'non_compliant' }, { sys_id: id(3), name: 'C', state: 'draft', status: '' }],
    sn_risk_m2m_risk_control: [{ sys_id: id(9), sn_risk_risk: X, sn_compliance_control: id(2) }],
  };
  it('follows the link between risks and controls', async () => {
    expect(names((await tool('list_grc_controls', { risk_sysid: X }, tables)).r.records)).toEqual(['B']);
    expect((await tool('list_grc_controls', { risk_sysid: id(5) }, tables)).r).toMatchObject({ count: 0, note: expect.any(String) });
  });
  it.each([['compliant', 'A'], ['non_compliant', 'B'], ['draft', 'C']])('"%s" looks in the right column', async (state, name) => {
    expect(names((await tool('list_grc_controls', { state }, tables)).r.records)).toEqual([name]);
  });
});

it('list_devops_pipelines lists all pipelines, or those that are tracked', async () => {
  const sn_devops_pipeline = [{ sys_id: id(1), name: 'A', track: 'true', record_type: 'pipeline' }, { sys_id: id(2), name: 'B', track: 'false', record_type: '' }];
  expect((await tool('list_devops_pipelines', {}, { sn_devops_pipeline })).r.count).toBe(2);
  expect((await tool('list_devops_pipelines', { active: true }, { sn_devops_pipeline })).r.pipelines).toMatchObject([{ name: 'A', active: 'true', type: 'pipeline' }]);
});

describe('portals', () => {
  const tables = {
    sp_portal: [{ sys_id: X, title: 'Help', url_suffix: 'help', homepage: id(1), login_page: id(1), sp_rectangle_menu: id(30) }],
    sp_rectangle_menu_item: [{ sys_id: id(31), sp_rectangle_menu: id(30), sp_page: id(2) }, { sys_id: id(32), sp_rectangle_menu: id(33), sp_page: id(3) }],
    sp_page: [{ sys_id: id(1), title: 'Home', id: 'index' }, { sys_id: id(2), title: 'Catalog', id: 'sc' }, { sys_id: id(3), title: 'Other', id: 'other' }],
    sp_instance: [{ sys_id: id(5), sp_widget: id(6), 'sp_column.sp_row.sp_container': id(7), 'sp_column.sp_row.sp_container.sp_page': id(1), 'sp_column.sp_row.sp_container.sp_page.id': 'index' }],
  };
  it('list_portal_pages returns the pages the portal points to', async () => {
    const { r } = await tool('list_portal_pages', { portal_sys_id: X }, tables);
    expect(r.records).toMatchObject([{ title: 'Home', used_as: ['homepage', 'login_page'], sp_portal: X }, { title: 'Catalog', used_as: ['menu item'] }]);
    expect(names((await tool('list_portal_pages', { portal_sys_id: X, query: 'cat' }, tables)).r.records)).toEqual(['Catalog']);
  });
  it('list_portals returns the home page and list_widget_instances the page', async () => {
    expect((await tool('list_portals', {}, tables)).r.records).toMatchObject([{ default_homepage: id(1) }]);
    expect((await tool('list_widget_instances', { widget_sys_id: id(6) }, tables)).r.records).toMatchObject([{ sp_container: id(7), sp_page: id(1), page_id: 'index' }]);
  });
  it('list_ux_pages finds pages through the experience', async () => {
    const ux = { sys_ux_page_registry: [{ sys_id: id(1), admin_panel: X, page: id(2) }], sys_ux_page: [{ sys_id: id(2), title: 'Landing' }, { sys_id: id(3), title: 'Not ours' }] };
    expect((await tool('list_ux_pages', { app_sys_id: X }, ux)).r.records).toMatchObject([{ name: 'Landing' }]);
    expect((await tool('list_ux_pages', { app_sys_id: id(9) }, ux)).r.note).toContain('list_uib_pages');
  });
});

describe('Virtual Agent', () => {
  const tables = {
    sys_cs_topic: [{ sys_id: id(1), name: 'Password', active: 'true', design_category: `${id(20)},${id(21)}` }, { sys_id: id(2), name: 'Laptop', active: 'true', design_category: '' }],
    sys_cb_topic_category: [{ sys_id: id(20), name: 'IT' }, { sys_id: id(21), name: 'Access' }],
    sys_cs_conversation: [{ sys_id: id(3), topic: id(1), 'consumer.user_id': X, state: 'completed', sys_created_on: '2999-01-01' }, { sys_id: id(4), topic: id(1), 'consumer.user_id': id(8), state: 'chatEnded', sys_created_on: '2999-01-01' }],
  };
  it.each(['list_va_topics_full', 'get_virtual_agent_topics'])('%s filters on a category and names it', async (name) => {
    expect((await tool(name, { category: 'IT' }, tables)).r.topics).toMatchObject([{ name: 'Password', category: 'IT, Access' }]);
    expect((await tool(name, { category: 'Nope' }, tables)).r).toMatchObject({ count: 0, note: expect.stringContaining('Nope') });
  });
  it('get_ms_copilot_topics names the categories', async () => {
    expect((await tool('get_ms_copilot_topics', {}, tables)).r.topics.map((t: any) => t.category)).toEqual(['IT, Access', null]);
  });
  it('list_va_conversations filters on the user', async () => {
    expect((await tool('list_va_conversations', { user_sys_id: X }, tables)).r.conversations).toMatchObject([{ sys_id: id(3), user: X }]);
  });
  it('create_va_topic saves the category and says what it cannot save', async () => {
    const f = await tool('create_va_topic', { name: 'A', category: id(20), fulfillment_type: 'custom' }, { sys_cs_topic: [] });
    expect(f.writes[0]!.body).toMatchObject({ design_category: id(20) });
    expect(f.writes[0]!.body).not.toHaveProperty('fulfillment_type');
    expect(f.r.note).toContain('fulfillment_type was not used');
  });
  it('ml_virtual_agent_nlu counts completed conversations only', async () => {
    expect((await tool('ml_virtual_agent_nlu', {}, tables)).r).toMatchObject({ total_conversations: 2, completed: 1 });
  });
});

it('ml_similar_incidents returns how each incident was closed', async () => {
  const incident = [{ sys_id: id(1), number: 'INC1', short_description: 'printer jam', state: '6', close_code: 'Known error' }];
  expect((await tool('ml_similar_incidents', { short_description: 'printer' }, { incident })).r.similar_incidents).toMatchObject([{ resolution_code: 'Known error' }]);
});
