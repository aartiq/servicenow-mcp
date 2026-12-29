/** The public listing texts: npm, the MCP Registry and the changelog. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8');

describe('MCP Registry entry', () => {
  const server = JSON.parse(read('server.json'));
  it('fits the registry limits and lists the hosted connector', () => {
    expect(server.description.length).toBeLessThanOrEqual(100);
    expect(server.title.length).toBeLessThanOrEqual(100);
    expect(server.remotes).toEqual([{ type: 'streamable-http', url: 'https://mcp.nowaikit.com/mcp' }]);
  });
  it('opens like the npm description and carries the same version', () => {
    const pkg = JSON.parse(read('package.json'));
    const opening = 'The #1 ServiceNow MCP server and AI app. 600+ tools and 40 AI skills for Claude, ';
    expect(pkg.description.startsWith(opening)).toBe(true);
    expect(server.description.startsWith(opening)).toBe(true);
    expect(server.version).toBe(pkg.version);
    expect(server.packages[0].version).toBe(pkg.version);
  });
});

describe('changelog', () => {
  it('lists features, or says a version was minor', () => {
    const text = read('CHANGELOG.md');
    expect(text).not.toMatch(/^### .*\bFix(ed|es)\b/m);
    for (const section of text.split(/^## \[/m).slice(2)) {
      const body = section.split('\n').slice(1).join('\n').replace(/^---$/gm, '').trim();
      expect(body, section.split('\n')[0]).not.toBe('');
      if (!body.includes('### ')) expect(body, section.split('\n')[0]).toBe('Minor fixes and enhancements.');
    }
  });
});
