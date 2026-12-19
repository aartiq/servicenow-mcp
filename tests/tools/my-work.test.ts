import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { executeCatalogToolCall } from '../../src/tools/catalog.js';
import { executeTaskToolCall } from '../../src/tools/task.js';
import type { ServiceNowClient } from '../../src/servicenow/client.js';

const queryRecords = vi.fn();
const client = { queryRecords } as unknown as ServiceNowClient;

describe('"my" tools filter on the signed-in user', () => {
  const saved = { u: process.env.SERVICENOW_USERNAME, b: process.env.SERVICENOW_BASIC_USERNAME };
  beforeEach(() => {
    queryRecords.mockReset().mockResolvedValue({ count: 0, records: [] });
    delete process.env.SERVICENOW_USERNAME;
    delete process.env.SERVICENOW_BASIC_USERNAME;
  });
  afterEach(() => {
    if (saved.u === undefined) delete process.env.SERVICENOW_USERNAME; else process.env.SERVICENOW_USERNAME = saved.u;
    if (saved.b === undefined) delete process.env.SERVICENOW_BASIC_USERNAME; else process.env.SERVICENOW_BASIC_USERNAME = saved.b;
  });

  it('get_my_approvals only asks for approvals of the current user, even with no username in the environment', async () => {
    await executeCatalogToolCall(client, 'get_my_approvals', {});
    const q = queryRecords.mock.calls[0][0];
    expect(q.table).toBe('sysapproval_approver');
    expect(q.query).toContain('approver=javascript:gs.getUserID()');
    expect(q.query).toContain('state=requested');
    expect(q.fields).toContain('sysapproval.number');
  });

  it('get_my_approvals ignores an environment username that may belong to another instance', async () => {
    process.env.SERVICENOW_BASIC_USERNAME = 'someone.else';
    await executeCatalogToolCall(client, 'get_my_approvals', { state: 'approved' });
    const q = queryRecords.mock.calls[0][0].query as string;
    expect(q).not.toContain('someone.else');
    expect(q).toContain('approver=javascript:gs.getUserID()^state=approved');
  });

  it('get_my_approvals still rejects a state that would add conditions', async () => {
    await expect(executeCatalogToolCall(client, 'get_my_approvals', { state: 'requested^ORstate=approved' })).rejects.toThrow(/Invalid/);
    expect(queryRecords).not.toHaveBeenCalled();
  });

  it('list_my_tasks only lists tasks assigned to the current user', async () => {
    await executeTaskToolCall(client, 'list_my_tasks', {});
    const q = queryRecords.mock.calls[0][0];
    expect(q.table).toBe('task');
    expect(q.query).toContain('assigned_to=javascript:gs.getUserID()');
  });
});
