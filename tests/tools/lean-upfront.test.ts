import { readdirSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { getCatalogTool, getTools } from '../../src/tools/index.js';
import { NOT_SUPPORTED_TOOLS } from '../../src/tools/tiers.js';

const before = process.env.MCP_TOOL_DISCOVERY;
afterEach(() => { if (before === undefined) delete process.env.MCP_TOOL_DISCOVERY; else process.env.MCP_TOOL_DISCOVERY = before; });
const upfront = () => getTools().filter((t: any) => t._meta?.['anthropic/alwaysLoad']).map((t) => t.name);

describe('tools that ask to be loaded upfront', () => {
  it('are search_tools and run_tool in lean mode, and none otherwise', () => {
    process.env.MCP_TOOL_DISCOVERY = 'lean';
    expect(upfront()).toEqual(['search_tools', 'run_tool']);
    delete process.env.MCP_TOOL_DISCOVERY;
    expect(upfront()).toEqual([]);
  });
});

describe('the tools the skills name', async () => {
  const caps = await Promise.all(readdirSync('src/prompts/capabilities').map((f) => import(`../../src/prompts/capabilities/${f.replace('.ts', '.js')}`)));
  const defs = caps.flatMap((m) => Object.values(m) as any[]).filter((c) => c?.recommendedTools);

  it('exist, and do the work themselves', () => {
    expect(defs.length).toBeGreaterThanOrEqual(40);
    for (const c of defs) for (const t of c.recommendedTools) {
      expect(getCatalogTool(t), `${c.name}: ${t}`).toBeTruthy();
      expect(NOT_SUPPORTED_TOOLS, `${c.name}: ${t}`).not.toContain(t);
    }
  });

  it('ops-deploy moves the set with the promote tools and can undo it', () => {
    const c = defs.find((d) => d.name === 'ops-deploy');
    const text = c.buildPrompt({}).map((m: any) => m.content.text).join('\n');
    for (const t of ['retrieve_update_set', 'get_update_set_preview', 'commit_retrieved_update_set', 'back_out_update_set']) expect(text).toContain(t);
    expect(text).not.toContain('`commit_changeset`');
  });
});
