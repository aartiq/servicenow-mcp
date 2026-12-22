/** list_instances, switch_instance and get_current_instance describe the instance a connection is bound to. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { executeTool } from '../../src/tools/index.js';
import { ServiceNowClient } from '../../src/servicenow/client.js';
import { instanceManager } from '../../src/servicenow/instances.js';
import { runWithDelegatedAuth } from '../../src/utils/request-context.js';

const KEYS = ['SN_INSTANCE_DEV_URL', 'SN_INSTANCE_PROD_URL', 'SERVICENOW_INSTANCE_URL', 'HOME', 'USERPROFILE'];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
beforeAll(() => {
  process.env.HOME = process.env.USERPROFILE = '/nonexistent-nowaikit-home';
  process.env.SN_INSTANCE_DEV_URL = 'https://dev-a.service-now.com';
  process.env.SN_INSTANCE_PROD_URL = 'https://prod-a.service-now.com';
  delete process.env.SERVICENOW_INSTANCE_URL;
  instanceManager.reload();
  instanceManager.switch('dev');
});
afterAll(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  instanceManager.reload();
});

const bound = (url = 'https://acme.service-now.com') => new ServiceNowClient({ instanceUrl: url, authMethod: 'basic', basic: { username: 'u', password: 'p' } });

describe('a connection signed in to one instance', () => {
  it('reports that instance, and never the server\'s own list', async () => {
    const list: any = await executeTool(bound(), 'list_instances', {});
    expect(list).toMatchObject({ current: 'acme', total: 1, instances: [{ name: 'acme', url: 'https://acme.service-now.com', active: true }] });
    expect(JSON.stringify(list)).not.toMatch(/dev-a|prod-a/);
    const current: any = await executeTool(bound(), 'get_current_instance', {});
    expect(current).toMatchObject({ name: 'acme', url: 'https://acme.service-now.com', other_instances: 0 });
    expect(current.note).toMatch(/one ServiceNow instance/);
  });

  it('switch_instance changes nothing and says how to use another instance', async () => {
    const r: any = await executeTool(bound(), 'switch_instance', { name: 'prod' });
    expect(r).toMatchObject({ action: 'not_switched', current: 'acme', requested: 'prod' });
    expect(instanceManager.getCurrentName()).toBe('dev');
  });

  it('a signed-in user on a host the server also has configured still sees only that host', async () => {
    const client = bound('https://dev-a.service-now.com');
    const list: any = await runWithDelegatedAuth({ bearerToken: 't', instanceUrl: 'https://dev-a.service-now.com' }, () => executeTool(client, 'list_instances', {}));
    expect(list.total).toBe(1);
    expect(JSON.stringify(list)).not.toContain('prod-a');
  });
});

describe('a local connection', () => {
  it('works on the configured instances as before', async () => {
    const list: any = await executeTool(instanceManager.getClient(), 'list_instances', {});
    expect(list).toMatchObject({ current: 'dev', total: 2 });
    // Another configured instance picked for one call is not a bound connection.
    expect(await executeTool(instanceManager.getClient('prod'), 'list_instances', {})).toMatchObject({ total: 2 });
    expect(await executeTool(instanceManager.getClient(), 'switch_instance', { name: 'prod' })).toMatchObject({ action: 'switched', active_instance: 'prod' });
    expect(await executeTool(instanceManager.getClient(), 'get_current_instance', {})).toMatchObject({ name: 'prod', other_instances: 1 });
    instanceManager.switch('dev');
  });
});
