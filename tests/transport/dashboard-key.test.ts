/** The built-in dashboard at / on a server that has NOWAIKIT_API_KEY set. */
import { describe, it, expect } from 'vitest';
import vm from 'node:vm';
import { mountDashboard } from '../../src/dashboard/index.js';

async function page(): Promise<string> {
  let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined;
  mountDashboard({ get: (path: string, h: typeof handler) => { if (path === '/') handler = h; } } as never);
  let html = '';
  await handler!({}, { writeHead() {}, end(s: string) { html = s; } });
  return html;
}

/** Run the page script with a stand-in DOM and a server that wants "Bearer secret". */
async function open(html: string, wantKey: string | null) {
  const nodes: Record<string, any> = {};
  const el = (id: string) => (nodes[id] ??= { style: { display: id === 'key-form' ? 'none' : '' }, value: '', textContent: '', innerHTML: '', querySelectorAll: () => [] });
  const store: Record<string, string> = {};
  const context = vm.createContext({
    document: { getElementById: el },
    sessionStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } },
    fetch: async (path: string, init: any = {}) => {
      const ok = path === '/health' || wantKey === null || init.headers?.Authorization === `Bearer ${wantKey}`;
      return { ok, status: ok ? 200 : init.headers ? 403 : 401, json: async () => (ok ? { count: 7, transport: 'http', tools: [{ name: 'query_records', description: 'd' }] } : { error: 'no' }) };
    },
  });
  vm.runInContext(/<script>([\s\S]*)<\/script>/.exec(html)![1]!, context);
  const settle = () => new Promise((r) => setTimeout(r, 10));
  await settle();
  return {
    el, store,
    enter: async (key: string) => { el('key').value = key; vm.runInContext('saveKey({preventDefault(){}})', context); await settle(); },
  };
}

describe('dashboard', () => {
  it('asks for the key, then loads with it and remembers it for the tab', async () => {
    const p = await open(await page(), 'secret');
    expect(p.el('key-form').style.display).toBe('block');
    await p.enter('wrong');
    expect(p.el('key-note').textContent).toMatch(/not accepted/);
    expect(p.store).toEqual({});
    await p.enter('secret');
    expect(p.el('tool-count').textContent).toBe(7);
    expect(p.el('key-form').style.display).toBe('none');
    expect(p.store).toEqual({ nowaikit_key: 'secret' });
  });

  it('loads straight away on a server without a key', async () => {
    const p = await open(await page(), null);
    expect(p.el('tool-count').textContent).toBe(7);
    expect(p.el('key-form').style.display).toBe('none');
  });
});
