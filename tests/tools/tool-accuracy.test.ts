/** Tool wording, packaging and results that must match what the tool really does. */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { catalogSize, executeTool, getCallableTools, getCatalogTool, getTools, searchTools } from '../../src/tools/index.js';
import { ServiceNowClient } from '../../src/servicenow/client.js';
import { NOT_SUPPORTED_TOOLS } from '../../src/tools/tiers.js';
import { getAgentStudioToolDefinitions } from '../../src/tools/agent-studio.js';
import { getAiAgentExecToolDefinitions } from '../../src/tools/ai-agent-exec.js';
import { getAiGovernanceToolDefinitions } from '../../src/tools/ai-governance.js';
import { getAiPlatformToolDefinitions } from '../../src/tools/ai-platform.js';
import { getAiGatewayToolDefinitions } from '../../src/tools/ai-gateway.js';
import { getSnMcpServersToolDefinitions } from '../../src/tools/sn-mcp-servers.js';
import { getActionFabricToolDefinitions } from '../../src/tools/action-fabric.js';
import { getOttoToolDefinitions } from '../../src/tools/otto.js';

const SID = 'a'.repeat(32);
const ENV = ['MCP_TOOL_PACKAGE', 'MCP_TOOL_DISCOVERY', 'NOWAIKIT_LIST_UNSUPPORTED_TOOLS', 'WRITE_ENABLED', 'SCRIPTING_ENABLED', 'ATF_ENABLED'];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const realFetch = globalThis.fetch;
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  globalThis.fetch = realFetch;
});
const client = () => new ServiceNowClient({ instanceUrl: 'https://acme.service-now.com', authMethod: 'basic', basic: { username: 'u', password: 'p' }, maxRetries: 0 });
const names = (tools: Array<{ name: string }>) => tools.map((t) => t.name);
function answer(body: unknown, status = 200) {
  globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
}

describe('tools that only answer "not supported"', () => {
  it('are not listed, searched or counted, in any mode', () => {
    for (const env of [{}, { MCP_TOOL_PACKAGE: 'platform_developer' }, { MCP_TOOL_DISCOVERY: 'lean' }]) {
      Object.assign(process.env, env);
      expect(getTools().filter((t) => /^Not supported/.test(t.description))).toEqual([]);
    }
    for (const n of NOT_SUPPORTED_TOOLS) expect(names(searchTools(n.replace(/_/g, ' '), 100)), n).not.toContain(n);
    delete process.env.MCP_TOOL_PACKAGE;
    delete process.env.MCP_TOOL_DISCOVERY;
    expect(catalogSize()).toBe(getTools().length - 1); // search_tools itself is not in the catalog
  });

  it('the list covers every tool described that way', () => {
    expect(names(getCallableTools().filter((t) => /^Not supported/.test(t.description))).sort()).toEqual([...NOT_SUPPORTED_TOOLS].sort());
  });

  it('stay callable, and can be listed again', () => {
    for (const n of NOT_SUPPORTED_TOOLS) expect(getCatalogTool(n), n).toBeTruthy();
    process.env.NOWAIKIT_LIST_UNSUPPORTED_TOOLS = 'true';
    expect(names(getTools())).toEqual(expect.arrayContaining(NOT_SUPPORTED_TOOLS));
  });
});

describe('ai_developer package', () => {
  it('holds every AI Agent Studio, AI Control Tower, Otto and Action Fabric tool', () => {
    process.env.MCP_TOOL_PACKAGE = 'ai_developer';
    const listed = names(getTools());
    const wanted = [getAgentStudioToolDefinitions, getAiAgentExecToolDefinitions, getAiGovernanceToolDefinitions, getAiPlatformToolDefinitions,
      getAiGatewayToolDefinitions, getSnMcpServersToolDefinitions, getActionFabricToolDefinitions, getOttoToolDefinitions].flatMap((f) => names(f()));
    expect(wanted.filter((n) => !listed.includes(n))).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });
});

describe('publish_changeset', () => {
  it('says it marks the set complete and creates no file', async () => {
    expect(getCatalogTool('publish_changeset')!.description).toMatch(/Mark an update set complete.*creates no XML file/);
    expect(getCatalogTool('export_update_set')!.description).not.toMatch(/^Get the XML/);
    Object.assign(process.env, { WRITE_ENABLED: 'true', SCRIPTING_ENABLED: 'true' });
    answer({ result: { sys_id: SID, state: 'complete' } });
    const r: any = await executeTool(client(), 'publish_changeset', { sys_id: SID });
    expect(r.summary).toBe(`Marked update set ${SID} complete`);
    expect(r.next_step).toMatch(/Export to XML/);
  });
});

describe('generate_report', () => {
  it('names the instance, not the skill, and counts sections in plain words', async () => {
    const section = { title: 'Health', content: '## Findings\n\n[HIGH] Something - detail', capability: 'scan-health' };
    const r: any = await executeTool(client(), 'generate_report', { format: 'pdf', title: 'T', capability: 'scan-health', sections: [section, section] });
    expect(r.file_path).toMatch(/scan-health_acme_\d{8}\.pdf$/);
    expect(r.message).toMatch(/2 sections\)$/);
    const register = r.file_path.replace(/\.pdf$/, '.findings.json');
    expect(JSON.parse(readFileSync(register, 'utf8')).instance).toBe('acme');
    const one: any = await executeTool(client(), 'generate_report', { format: 'pdf', title: 'T', content: section.content });
    expect(one.message).toMatch(/1 section\)$/);
    for (const f of [r.file_path, register, register.replace('.json', '.csv'), one.file_path]) if (existsSync(f)) rmSync(f);
  });
});

describe('run_atf_suite and execute_script guidance', () => {
  it('names the role ServiceNow checks', async () => {
    process.env.ATF_ENABLED = 'true';
    answer({ error: { message: 'User Not Authorized' } }, 403);
    await expect(executeTool(client(), 'run_atf_suite', { sys_id: SID })).rejects.toThrow(/sn_cicd\.sys_ci_automation role/);
  });

  it('tells the assistant to return the output', () => {
    const def = getCatalogTool('execute_script')! as any;
    expect(def.description).toMatch(/return statement/);
    expect(def.inputSchema.properties.script.description).toMatch(/return/);
    expect(`${def.description}${def.inputSchema.properties.script.description}`).not.toMatch(/[Uu]se gs\.print|output with gs\.print/);
  });
});
