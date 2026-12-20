/**
 * MCP Events extension (io.modelcontextprotocol/events) end to end against the built server
 * (dist/server.js): server/discover declares it, events/list answers, unsupported delivery modes and
 * unknown event types return the extension's error codes, 2025-era initialize never names it, and
 * NOWAIKIT_MCP_EVENTS=false turns it off. ServiceNow is never contacted.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as z from 'zod';
import { Client as LegacyClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport as LegacyStdioTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const ROOT = resolve(__dirname, '../..');
const SERVER_JS = join(ROOT, 'dist', 'server.js');
const EVENTS_EXT = 'io.modelcontextprotocol/events';
const TIMEOUT = 60_000;
const Any = z.looseObject({});

let home: string;

function serverEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH || '',
    HOME: home,
    SERVICENOW_INSTANCE_URL: 'https://nowaikit-events-test.invalid',
    SERVICENOW_USERNAME: 'fake-user',
    SERVICENOW_PASSWORD: 'fake-pass',
    NOWAIKIT_AUDIT_DISABLED: 'true',
    ...extra,
  };
}

async function modernStdio(extra: Record<string, string> = {}): Promise<Client> {
  const client = new Client({ name: 'events-test', version: '1.0.0' }, { capabilities: { extensions: { [EVENTS_EXT]: {} } }, versionNegotiation: { mode: 'auto' } });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER_JS], env: serverEnv(extra), cwd: home, stderr: 'ignore' }));
  expect(client.getProtocolEra()).toBe('modern');
  return client;
}

beforeAll(() => {
  if (!existsSync(SERVER_JS)) execSync('npx tsc', { cwd: ROOT, stdio: 'ignore' });
  home = mkdtempSync(join(tmpdir(), 'nowaikit-events-'));
}, 180_000);

afterAll(() => rmSync(home, { recursive: true, force: true }));

describe('Events extension (2026-07-28)', () => {
  it('declares the extension and lists the event types', async () => {
    const client = await modernStdio();
    try {
      expect((client.getServerCapabilities() as any).extensions?.[EVENTS_EXT]).toEqual({});
      const list: any = await client.request({ method: 'events/list', params: {} } as any, Any);
      expect(list.events.map((e: any) => e.name)).toEqual(['incident.changed', 'change_request.changed', 'approval.requested']);
      expect(list.events.every((e: any) => e.delivery.join() === 'poll')).toBe(true);
    } finally { await client.close(); }
  }, TIMEOUT);

  it('answers Unsupported for push and webhook, NotFound for unknown events, InvalidParams for bad arguments', async () => {
    const client = await modernStdio();
    try {
      await expect(client.request({ method: 'events/stream', params: { name: 'incident.changed' } } as any, Any)).rejects.toMatchObject({ code: -32026 });
      await expect(client.request({ method: 'events/subscribe', params: { name: 'incident.changed' } } as any, Any)).rejects.toMatchObject({ code: -32026 });
      await expect(client.request({ method: 'events/poll', params: { name: 'nope.changed', cursor: null } } as any, Any)).rejects.toMatchObject({ code: -32023 });
      await expect(client.request({ method: 'events/poll', params: { name: 'incident.changed', arguments: { priority: ['9'] }, cursor: null } } as any, Any)).rejects.toMatchObject({ code: -32602 });
    } finally { await client.close(); }
  }, TIMEOUT);

  it('NOWAIKIT_MCP_EVENTS=false removes the extension and the methods', async () => {
    const client = await modernStdio({ NOWAIKIT_MCP_EVENTS: 'false' });
    try {
      expect((client.getServerCapabilities() as any).extensions?.[EVENTS_EXT]).toBeUndefined();
      await expect(client.request({ method: 'events/list', params: {} } as any, Any)).rejects.toThrow();
    } finally { await client.close(); }
  }, TIMEOUT);

  it('2025-era initialize does not name it', async () => {
    const client = new LegacyClient({ name: 'legacy-events', version: '1.0.0' }, { capabilities: {} });
    await client.connect(new LegacyStdioTransport({ command: process.execPath, args: [SERVER_JS], env: serverEnv(), cwd: home, stderr: 'ignore' }));
    try {
      expect((client.getServerCapabilities() as any).extensions).toBeUndefined();
    } finally { await client.close(); }
  }, TIMEOUT);
});
