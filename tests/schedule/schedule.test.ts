import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanName, cronLine, describeWhen, launchdPlist, loadSchedules, parseWhen, saveSchedules, windowsTask, type Schedule } from '../../src/schedule/index.js';
import { changesMarkdown, compareRegisters, type Finding } from '../../src/schedule/compare.js';
import { saveRun, schedulable, withChanges } from '../../src/schedule/run.js';
import { resolveLlm } from '../../src/cli/llm-config.js';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sch-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const make = (o: Partial<Schedule> = {}): Schedule => ({ name: 'weekly', capability: 'scan-health', instance: 'dev', every: 'week', day: 1, hour: 7, minute: 30, format: 'md', args: {}, folder: join(dir, 'My reports'), created: '', ...o });
const f = (title: string, severity = 'high', record_url = ''): Finding => ({ id: '', category: 'Scripts', title, severity, record_url });

describe('when', () => {
  it('reads days and times', () => {
    expect(parseWhen('monday', '07:30')).toEqual({ every: 'week', day: 1, hour: 7, minute: 30 });
    expect(parseWhen('every Fri', '9:05')).toMatchObject({ day: 5, hour: 9, minute: 5 });
    expect(parseWhen('daily', '00:00')).toMatchObject({ every: 'day', hour: 0 });
    expect(describeWhen(make())).toBe('Every Monday at 07:30');
  });
  it('refuses what it does not understand', () => {
    for (const [e, a] of [['moonday', '07:00'], ['t', '07:00'], ['day', '25:00'], ['day', '7am']]) expect(() => parseWhen(e!, a!)).toThrow();
    expect(() => cleanName('!!!')).toThrow();
  });
  it('makes names safe for files and schedulers', () => expect(cleanName('Weekly; rm -rf /')).toBe('weekly-rm-rf'));
});

describe('the scheduler entries', () => {
  const cli = '/Users/x y/node_modules/nowaikit/dist/cli/index.js';
  it('launchd: runs the named schedule at that time, with paths escaped', () => {
    const p = launchdPlist(make(), '/a&b/node', cli, '/log');
    expect(p).toContain('<key>Weekday</key><integer>1</integer>');
    expect(p).toContain('<key>Hour</key><integer>7</integer>');
    expect(p).toContain('<string>/a&amp;b/node</string>');
    expect(launchdPlist(make({ every: 'day' }), 'n', cli, 'l')).not.toContain('Weekday');
  });
  it('cron: quotes paths and carries its own marker', () => {
    const l = cronLine(make(), '/usr/bin/node', cli, "/tmp/it's");
    expect(l.startsWith('30 7 * * 1 ')).toBe(true);
    expect(l).toContain(`'${cli}' 'schedule' 'run' 'weekly'`);
    expect(l).toContain(`'/tmp/it'\\''s'`);
    expect(l.endsWith('# com.nowaikit.schedule.weekly')).toBe(true);
  });
  it('Windows: daily and weekly', () => {
    expect(windowsTask(make(), 'C:\\n.exe', 'C:\\c.js')).toEqual(expect.arrayContaining(['/SC', 'WEEKLY', '/D', 'MON', '/ST', '07:30', '"C:\\n.exe" "C:\\c.js" schedule run weekly']));
    expect(windowsTask(make({ every: 'day' }), 'n', 'c')).toContain('DAILY');
  });
});

describe('what may be scheduled', () => {
  it('only scans and reviews', () => {
    const s = schedulable();
    expect(s).toContain('scan-health'); expect(s).toContain('review-acls');
    expect(s.some((n) => /^(build|ops|docs)-/.test(n))).toBe(false);
  });
  it('keeps the list private to the user', () => {
    saveSchedules([make()], dir);
    expect(loadSchedules(dir)).toHaveLength(1);
    if (process.platform !== 'win32') expect(statSync(join(dir, '.config', 'nowaikit', 'schedules.json')).mode & 0o777).toBe(0o600);
  });
  it('does not count a key that only exists in this terminal', () => {
    expect(resolveLlm({}, undefined, {}).ready).toBe(false);
    expect(resolveLlm({}, undefined, { ANTHROPIC_API_KEY: 'x' }).ready).toBe(true);
    expect(resolveLlm({ provider: 'ollama' }, { aiProvider: 'anthropic', aiModel: 'm', aiApiKey: 'k' } as any, {}).config).toMatchObject({ provider: 'ollama', model: undefined, apiKey: undefined });
  });
});

describe('what changed since last time', () => {
  it('matches the same finding when the wording or a number moved, and a record by its link', () => {
    const url = 'https://x/sys_script.do?sys_id=' + 'a'.repeat(32);
    const c = compareRegisters(
      { date: '2027-01-04', score: 60, findings: [f('207 flow runs waiting more than 14 days'), f('Business rule updates current', 'medium', url), f('Six certificates expired')] },
      { score: 72, findings: [f('Flow runs waiting for more than 14 days: 231'), f('Recursive update in rule', 'high', url), f('Public page added without review')] });
    expect(c.new.map((x) => x.title)).toEqual(['Public page added without review']);
    expect(c.resolved.map((x) => x.title)).toEqual(['Six certificates expired']);
    expect(c).toMatchObject({ still_open: 2, worse: [{ from: 'medium', to: 'high' }], score: { from: 60, to: 72 } });
  });
  it('does not mix up different findings that share words', () => {
    const c = compareRegisters({ findings: [f('Table incident has no active owner')] }, { findings: [f('Table change_request misses an index')] });
    expect(c).toMatchObject({ still_open: 0 }); expect(c.new).toHaveLength(1);
  });
  it('matches a reworded finding that kept its ID, and not two that share only a number', () => {
    const g = (id: string, title: string) => ({ ...f(title), id });
    const c = compareRegisters({ findings: [g('KEV-01', 'All KEV deadlines missed'), g('SEC-02', 'Orphaned roles')] }, { findings: [g('KEV-01', 'Every KEV item missed its CISA due date'), g('SEC-02', 'Expired certificate')] });
    expect(c.still_open).toBe(1);
    expect(c.new.map((x) => x.title)).toEqual(['Expired certificate']);
  });
  it('says so on the first run', () => expect(changesMarkdown(null)).toContain('first run'));
  it('keeps a report without headings out of the changes section', () => expect(withChanges('[HIGH] Something', null)).toContain('## Report\n\n[HIGH] Something'));
  it('puts the changes after the title', () => expect(withChanges('# Health\n\n## Summary\ntext', null)).toMatch(/^# Health\n\n## What changed since last time[\s\S]*## Summary/));
});

describe('saving runs', () => {
  const one = '# Health\n\n## Scripts\n- [HIGH] Business rule updates current in loop\n- [LOW] Old log statements left\n\nScore: 60/100\n';
  const two = '# Health\n\n## Scripts\n- [HIGH] Business rule updates current in loop\n- [HIGH] Certificate expired for mail\n\nScore: 70/100\n';
  it('compares with the run before it, and never counts the changes list as findings', async () => {
    const s = make();
    expect((await saveRun(s, one, 'https://x', new Date(2027, 0, 4, 7, 30))).changes).toBeNull();
    const r = await saveRun(s, two, 'https://x', new Date(2027, 0, 11, 7, 30));
    expect(r.changes).toMatchObject({ since: '2027-01-04', still_open: 1, score: { from: 60, to: 70 } });
    expect(readFileSync(r.file, 'utf8')).toContain('1 new, 1 no longer reported, 1 still open');
    expect(JSON.parse(readFileSync(r.file.replace('.md', '.findings.json'), 'utf8')).findings).toHaveLength(2);
  });
  it('does not call an unreadable report clean, and compares the next one with the last good one', async () => {
    const s = make(); const at = (d: number) => new Date(2027, 0, d, 7, 30);
    await saveRun(s, one, 'https://x', at(4));
    const bad = await saveRun(s, 'EXECUTIVE SUMMARY\nTwo problems.\n\n[FLOWS] - Stalled Recommendation: fix\n[CERTS] - Expired Recommendation: renew', 'https://x', at(11));
    expect(bad).toMatchObject({ changes: null, unreadable: true });
    expect(readFileSync(bad.file, 'utf8')).toContain('no severity labels');
    expect((await saveRun(s, two, 'https://x', at(18))).changes).toMatchObject({ since: '2027-01-04', still_open: 1 });
  });
  it('never compares with another report or instance in the same folder', async () => {
    await saveRun(make({ capability: 'scan-security' }), one, 'https://x', new Date(2027, 0, 4, 7, 30));
    await saveRun(make({ instance: 'test' }), one, 'https://x', new Date(2027, 0, 5, 7, 30));
    expect((await saveRun(make(), two, 'https://x', new Date(2027, 0, 11, 7, 30))).changes).toBeNull();
  });
  it('makes a PDF with the register beside it', async () => {
    const s = make({ format: 'pdf' });
    const r = await saveRun(s, one, 'https://x', new Date(2027, 0, 4, 7, 30));
    expect(existsSync(r.file)).toBe(true);
    expect(readdirSync(s.folder).sort()).toEqual(['2027-01-04_0730.findings.csv', '2027-01-04_0730.findings.json', '2027-01-04_0730.pdf']);
  });
});
