import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ServerManager } from '../../desktop/main/server-manager.js';

const file = join(mkdtempSync(join(tmpdir(), 'nwk-srv-')), 'server.mjs');
writeFileSync(file, `process.on('SIGTERM',()=>setTimeout(()=>process.exit(0),300)); process.stdin.resume(); setInterval(()=>{},1000)`);
class Manager extends ServerManager { override getServerPath(): string { return file; } }

describe('desktop server manager', () => {
  it('keeps the new server when the old one exits late, as it does on Restart', async () => {
    const m = new Manager(); const instance = { name: 'a', instanceUrl: 'https://a.service-now.com', authMethod: 'basic' } as never;
    const first = m.start(instance);
    const second = await m.start(instance);
    expect((await first).success).toBe(false);
    expect(second.success).toBe(true);
    expect(m.getStatus()).toMatchObject({ running: true, instance: 'a' });
    m.stopAll();
    expect(m.getStatus().running).toBe(false);
  }, 15000);
});
