/**
 * Skills over MCP (io.modelcontextprotocol/skills) end to end against the built server (dist/server.js):
 * server/discover declares the extension, skills/list and skills/get return entries whose digests match
 * the bytes resources/read serves, 2025-era initialize never names it, and NOWAIKIT_MCP_SKILLS=false
 * turns it off. ServiceNow is never called: skills are static.
 */
import { stopServers } from '../helpers/stop-servers.js';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import * as z from 'zod';
import { Client as LegacyClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport as LegacyStdioTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const ROOT = resolve(__dirname, '../..');
const SERVER_JS = join(ROOT, 'dist', 'server.js');
const SKILLS_EXT = 'io.modelcontextprotocol/skills';
const TASKS_EXT = 'io.modelcontextprotocol/tasks';
const TRIAGE = 'skill://servicenow-incident-triage/SKILL.md';
const TIMEOUT = 60_000;
const Any = z.looseObject({});

let home: string;
const children: ChildProcess[] = [];

function serverEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH || '',
    HOME: home,
    // Never contacted: skills need no instance.
    SERVICENOW_INSTANCE_URL: 'https://nowaikit-skills-test.invalid',
    SERVICENOW_USERNAME: 'fake-user',
    SERVICENOW_PASSWORD: 'fake-pass',
    NOWAIKIT_AUDIT_DISABLED: 'true',
    ...extra,
  };
}

async function modernStdio(extra: Record<string, string> = {}): Promise<Client> {
  const client = new Client({ name: 'skills-test', version: '1.0.0' }, { capabilities: { extensions: { [SKILLS_EXT]: {} } }, versionNegotiation: { mode: 'auto' } });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER_JS], env: serverEnv(extra), cwd: home, stderr: 'ignore' }));
  expect(client.getProtocolEra()).toBe('modern');
  return client;
}

async function startHttpServer(): Promise<string> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  const child = spawn(process.execPath, [SERVER_JS], { cwd: home, env: serverEnv({ TRANSPORT: 'http', HOST: '127.0.0.1', PORT: String(port) }), stdio: ['ignore', 'ignore', 'ignore'] });
  children.push(child);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 200; i++) {
    try { if ((await fetch(`${base}/health`)).ok) return `${base}/mcp`; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('HTTP server did not start');
}

beforeAll(() => {
  if (!existsSync(SERVER_JS)) execSync('npx tsc', { cwd: ROOT, stdio: 'ignore' });
  home = mkdtempSync(join(tmpdir(), 'nowaikit-skills-'));
}, 180_000);

afterAll(async () => {
  await stopServers(children);
  rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

describe('Skills extension (2026-07-28)', () => {
  it('declares the extension next to resources and tasks over stdio', async () => {
    const client = await modernStdio();
    try {
      const caps = client.getServerCapabilities() as any;
      expect(caps.extensions?.[SKILLS_EXT]).toEqual({});
      expect(caps.extensions?.[TASKS_EXT]).toEqual({});
      expect(caps.resources).toBeTruthy();
    } finally { await client.close(); }
  }, TIMEOUT);

  it('lists every bundled skill with a manifest whose digests match resources/read', async () => {
    const client = await modernStdio();
    try {
      const list: any = await client.request({ method: 'skills/list', params: {} } as any, Any);
      expect(list.ttlMs).toBeGreaterThan(0);
      expect(list.cacheScope).toBe('public');
      expect(list.skills.length).toBe(13);
      expect(list.nextCursor).toBeUndefined();
      for (const s of list.skills) {
        expect(s.uri).toBe(`skill://${s.frontmatter.name}/SKILL.md`);
        expect(s.frontmatter.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
        expect(s.frontmatter.name).not.toBe('anthropic-skills');
        expect(s.frontmatter.description.length).toBeGreaterThan(20);
        expect(s.resources[0].uri).toBe(s.uri);
      }
      const triage = list.skills.find((s: any) => s.uri === TRIAGE);
      const read: any = await client.request({ method: 'resources/read', params: { uri: TRIAGE } } as any, Any);
      const text = read.contents[0].text as string;
      expect(read.contents[0]).toMatchObject({ uri: TRIAGE, mimeType: 'text/markdown' });
      const bytes = Buffer.from(text, 'utf8');
      expect(bytes.length).toBe(triage.resources[0].size);
      expect(`sha256:${createHash('sha256').update(bytes).digest('hex')}`).toBe(triage.resources[0].digest);
      expect(text).toMatch(/^---\nname: servicenow-incident-triage\n/);
    } finally { await client.close(); }
  }, TIMEOUT);

  it('gets one skill by URI and refuses unknown ones with invalid params', async () => {
    const client = await modernStdio();
    try {
      const got: any = await client.request({ method: 'skills/get', params: { uri: TRIAGE } } as any, Any);
      expect(got.skill.uri).toBe(TRIAGE);
      expect(got.skill.frontmatter.name).toBe('servicenow-incident-triage');
      await expect(client.request({ method: 'skills/get', params: { uri: 'skill://nope/SKILL.md' } } as any, Any)).rejects.toThrow(/Unknown skill/);
      await expect(client.request({ method: 'resources/read', params: { uri: 'skill://servicenow-incident-triage/../../package.json' } } as any, Any)).rejects.toThrow(/Unknown skill resource/);
    } finally { await client.close(); }
  }, TIMEOUT);

  it('works over Streamable HTTP too', async () => {
    const url = await startHttpServer();
    const client = new Client({ name: 'skills-http', version: '1.0.0' }, { capabilities: {}, versionNegotiation: { mode: 'auto' } });
    await client.connect(new StreamableHTTPClientTransport(new URL(url)));
    try {
      expect((client.getServerCapabilities() as any).extensions?.[SKILLS_EXT]).toEqual({});
      const list: any = await client.request({ method: 'skills/list', params: {} } as any, Any);
      expect(list.skills.length).toBe(13);
    } finally { await client.close(); }
  }, TIMEOUT);

  it('NOWAIKIT_MCP_SKILLS=false removes the extension and the methods', async () => {
    const client = await modernStdio({ NOWAIKIT_MCP_SKILLS: 'false' });
    try {
      const caps = client.getServerCapabilities() as any;
      expect(caps.extensions?.[SKILLS_EXT]).toBeUndefined();
      expect(caps.extensions?.[TASKS_EXT]).toEqual({});
      await expect(client.request({ method: 'skills/list', params: {} } as any, Any)).rejects.toThrow();
    } finally { await client.close(); }
  }, TIMEOUT);
});

describe('Skills extension and 2025-era clients', () => {
  it('initialize names neither 2026-only extension, and tools still list', async () => {
    const client = new LegacyClient({ name: 'legacy-skills', version: '1.0.0' }, { capabilities: {} });
    await client.connect(new LegacyStdioTransport({ command: process.execPath, args: [SERVER_JS], env: serverEnv(), cwd: home, stderr: 'ignore' }));
    try {
      const caps = client.getServerCapabilities() as any;
      expect(caps.extensions).toBeUndefined();
      expect(caps.resources).toBeTruthy();
      const { tools } = await client.listTools();
      expect(tools.length).toBeGreaterThan(100);
    } finally { await client.close(); }
  }, TIMEOUT);
});
