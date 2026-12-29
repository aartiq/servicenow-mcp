import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ConfigStore } from '../../desktop/main/config-store.js';

const mine = { name: 'mine', instanceUrl: 'https://mine.service-now.com', authMethod: 'basic' as const, username: 'u', password: 'secret-word' };

/** A store in throwaway folders. Never the real ones. */
function place(together: boolean): { list: string; data: string; open: () => ConfigStore } {
  const home = mkdtempSync(join(tmpdir(), 'nwk-home-'));
  const shared = join(home, 'shared');
  const data = together ? shared : join(home, 'app');
  mkdirSync(data, { recursive: true });
  return { list: join(data, 'instances.json'), data, open: () => new ConfigStore(data, shared) };
}

describe('the instance list the desktop app shares with the command line', () => {
  it('keeps the instances the app does not know, and is private', () => {
    const { list, open } = place(true);
    writeFileSync(list, JSON.stringify({ version: 1, defaultInstance: 'other', instances: { other: { name: 'other', password: 'p' } } }), { mode: 0o644 });
    const store = open();
    store.addInstance({ ...mine, writeEnabled: true, scriptingEnabled: true });
    const saved = JSON.parse(readFileSync(list, 'utf8'));
    expect(Object.keys(saved.instances)).toEqual(['other', 'mine']);
    expect(saved.instances.mine).toMatchObject({ writeEnabled: true, scriptingEnabled: true, cmdbWriteEnabled: false });
    if (process.platform !== 'win32') expect(statSync(list).mode & 0o777).toBe(0o600);
    store.removeInstance('mine');
    expect(Object.keys(JSON.parse(readFileSync(list, 'utf8')).instances)).toEqual(['other']);
  });

  it('leaves a list it cannot read alone', () => {
    const { list, open } = place(true);
    writeFileSync(list, '{ broken');
    open().addInstance(mine);
    expect(readFileSync(list, 'utf8')).toBe('{ broken');
  });

  it('never leaves a password in a second file when nothing reads it', () => {
    const { list, data, open } = place(false);
    writeFileSync(list, JSON.stringify({ instances: { mine } }));
    const store = open();
    store.addInstance(mine);
    expect(existsSync(list)).toBe(false);
    expect(readFileSync(join(data, 'config.json'), 'utf8')).not.toContain('secret-word');
    expect(open().getInstances()[0].password).toBe('secret-word');
  });
});
