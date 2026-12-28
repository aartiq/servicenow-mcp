/**
 * Scheduled reports: run a scan or review every day or week and save it, with what changed since the
 * last run at the top.
 *
 * The computer's own scheduler starts it (launchd on a Mac, cron on Linux, Task Scheduler on
 * Windows), so nothing has to stay open. Only scans and reviews can be scheduled, and those runs
 * only read from ServiceNow. No password or key is written into a schedule: a run uses the
 * connection and AI provider saved by "nowaikit setup".
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export interface Schedule {
  name: string; capability: string; instance: string; every: 'day' | 'week'; day?: number; hour: number; minute: number;
  format: 'pdf' | 'pptx' | 'docx' | 'md'; args: Record<string, string>; provider?: string; model?: string; folder: string; created: string; brand?: Record<string, string>; last_run?: string; last_result?: string;
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export const dayName = (d: number) => DAYS[d]!.replace(/^./, (c) => c.toUpperCase());

export function parseWhen(every: string, at: string): Pick<Schedule, 'every' | 'day' | 'hour' | 'minute'> {
  const e = every.trim().toLowerCase().replace(/^every\s+/, '');
  const t = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(at.trim());
  if (!t) throw new Error(`"${at}" is not a time. Use 24-hour time such as 07:30.`);
  const time = { hour: Number(t[1]), minute: Number(t[2]) };
  if (e === 'day' || e === 'daily') return { every: 'day', ...time };
  const day = e === 'week' || e === 'weekly' ? 1 : DAYS.findIndex((d) => e.length >= 3 && d.startsWith(e));
  if (day < 0) throw new Error(`"${every}" is not a day. Use "day", "week" or a weekday such as "monday".`);
  return { every: 'week', day, ...time };
}

export const describeWhen = (s: Pick<Schedule, 'every' | 'day' | 'hour' | 'minute'>) => `${s.every === 'day' ? 'Every day' : `Every ${dayName(s.day ?? 1)}`} at ${String(s.hour).padStart(2, '0')}:${String(s.minute).padStart(2, '0')}`;

/** Lower case letters, digits and dashes only: the name ends up in file names and scheduler entries. */
export function cleanName(name: string): string {
  const n = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
  if (!n) throw new Error('Give the schedule a name with letters or digits.');
  return n;
}

export const baseDir = (home = homedir()) => join(home, '.config', 'nowaikit');
const storePath = (home?: string) => join(baseDir(home), 'schedules.json');

export function loadSchedules(home?: string): Schedule[] {
  try { const v = JSON.parse(readFileSync(storePath(home), 'utf8')); return Array.isArray(v?.schedules) ? v.schedules : []; } catch { return []; }
}
export function saveSchedules(list: Schedule[], home?: string): void {
  mkdirSync(baseDir(home), { recursive: true, mode: 0o700 });
  writeFileSync(storePath(home), JSON.stringify({ version: 1, schedules: list }, null, 2), { mode: 0o600 });
  try { chmodSync(storePath(home), 0o600); } catch { /* Windows */ }
}

// ─── The computer's scheduler ────────────────────────────────────────────────

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const label = (name: string) => `com.nowaikit.schedule.${name}`;
const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** launchd starts programs with a short PATH, so node's own folder and the usual ones are passed on. */
const pathFor = (node: string) => [...new Set([join(node, '..'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', join(homedir(), '.local', 'bin')])].join(':');

export function launchdPlist(s: Schedule, node: string, cli: string, log: string): string {
  const cal = [...(s.every === 'week' ? [['Weekday', s.day ?? 1]] : []), ['Hour', s.hour], ['Minute', s.minute]].map(([k, v]) => `    <key>${k}</key><integer>${v}</integer>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label(s.name)}</string>
  <key>ProgramArguments</key><array>${[node, cli, 'schedule', 'run', s.name].map((a) => `<string>${xml(a)}</string>`).join('')}</array>
  <key>EnvironmentVariables</key><dict><key>HOME</key><string>${xml(homedir())}</string><key>PATH</key><string>${xml(pathFor(node))}</string><key>NOWAIKIT_NO_UPDATE_CHECK</key><string>1</string></dict>
  <key>StartCalendarInterval</key><dict>
${cal}
  </dict>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>
`;
}

export const cronLine = (s: Schedule, node: string, cli: string, log: string) => `${s.minute} ${s.hour} * * ${s.every === 'week' ? s.day ?? 1 : '*'} PATH=${sh(pathFor(node))} NOWAIKIT_NO_UPDATE_CHECK=1 ${[node, cli, 'schedule', 'run', s.name].map(sh).join(' ').replace(/%/g, '\\%')} >> ${sh(log).replace(/%/g, '\\%')} 2>&1 # ${label(s.name)}`;

export function windowsTask(s: Schedule, node: string, cli: string): string[] {
  const when = `${String(s.hour).padStart(2, '0')}:${String(s.minute).padStart(2, '0')}`;
  return ['/Create', '/F', '/TN', `NowAIKit\\${s.name}`, '/TR', `"${node}" "${cli}" schedule run ${s.name}`, '/ST', when, ...(s.every === 'week' ? ['/SC', 'WEEKLY', '/D', DAYS[s.day ?? 1]!.slice(0, 3).toUpperCase()] : ['/SC', 'DAILY'])];
}

const run = (cmd: string, args: string[], input?: string) => { const r = spawnSync(cmd, args, { encoding: 'utf8', input }); return { ok: r.status === 0, out: r.stdout ?? '', error: (r.stderr || r.error?.message || '').trim() }; };
const plistPath = (name: string) => join(homedir(), 'Library', 'LaunchAgents', `${label(name)}.plist`);
const crontab = () => { const r = run('crontab', ['-l']); return r.ok ? r.out.split('\n').filter((l, i, a) => l || i < a.length - 1) : []; };

export function install(s: Schedule, node: string, cli: string): void {
  mkdirSync(s.folder, { recursive: true, mode: 0o700 });
  const log = join(s.folder, 'run.log'); let r: { ok: boolean; error: string };
  if (process.platform === 'darwin') {
    const p = plistPath(s.name); const domain = `gui/${process.getuid!()}`;
    mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, launchdPlist(s, node, cli, log), { mode: 0o644 });
    run('launchctl', ['bootout', `${domain}/${label(s.name)}`]);
    r = run('launchctl', ['bootstrap', domain, p]);
    if (!r.ok) rmSync(p, { force: true });
  } else if (process.platform === 'win32') r = run('schtasks', windowsTask(s, node, cli));
  else r = run('crontab', ['-'], [...crontab().filter((l) => !l.endsWith(`# ${label(s.name)}`)), cronLine(s, node, cli, log), ''].join('\n'));
  if (!r.ok) throw new Error(`The computer's scheduler did not accept it: ${r.error || 'no reason given'}`);
}

export function uninstall(name: string): void {
  if (process.platform === 'darwin') { run('launchctl', ['bootout', `gui/${process.getuid!()}/${label(name)}`]); rmSync(plistPath(name), { force: true }); }
  else if (process.platform === 'win32') run('schtasks', ['/Delete', '/F', '/TN', `NowAIKit\\${name}`]);
  else { const lines = crontab(); const rest = lines.filter((l) => !l.endsWith(`# ${label(name)}`)); if (rest.length !== lines.length) run('crontab', ['-'], [...rest, ''].join('\n')); }
}

// ─── History ─────────────────────────────────────────────────────────────────

/** Sortable and safe in a file name on every system. */
export const stamp = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;

/** The findings of the newest earlier run of the same report on the same instance, or null. */
export function lastRegister(folder: string, before: string, of: Pick<Schedule, 'capability' | 'instance'>): any | null {
  if (!existsSync(folder)) return null;
  for (const f of readdirSync(folder).filter((x) => x.endsWith('.findings.json') && x.slice(0, before.length) < before).sort().reverse()) {
    try { const v = JSON.parse(readFileSync(join(folder, f), 'utf8')); if (Array.isArray(v?.findings) && !v.unreadable && v.capability === of.capability && v.instance === of.instance) return { ...v, date: f.slice(0, 10) }; } catch { /* try the one before it */ }
  }
  return null;
}
