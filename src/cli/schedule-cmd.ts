/** "nowaikit schedule": reports that run by themselves. */
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import type { Command } from 'commander';
import { loadConfig } from './config-store.js';
import { resolveLlm } from './llm-config.js';
import { cleanName, describeWhen, install, loadSchedules, parseWhen, saveSchedules, uninstall, type Schedule } from '../schedule/index.js';

/** A node path that survives an upgrade: a link such as /opt/homebrew/bin/node, when it is this same node. */
function stableNode(): string {
  for (const p of ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']) {
    try { if (realpathSync(p) === realpathSync(process.execPath)) return p; } catch { /* not there */ }
  }
  return process.execPath;
}

/** The installed CLI. A copy that npx fetched can be cleaned away at any time, so it is refused. */
export function cliPath(argv1 = process.argv[1] ?? ''): string {
  const p = realpathSync(argv1);
  if (p.split(sep).includes('_npx')) throw new Error('This copy of NowAIKit was started with npx and will not stay on the computer. Install it first: npm install -g nowaikit');
  return p;
}

const collect = (v: string, prev: Record<string, string>) => { const i = v.indexOf('='); if (i <= 0) throw new Error(`--arg expects key=value, got "${v}"`); return { ...prev, [v.slice(0, i).trim()]: v.slice(i + 1).trim() }; };
const guard = <A extends unknown[]>(fn: (...a: A) => Promise<void> | void) => async (...a: A) => { try { await fn(...a); } catch (e) { console.error(`\n  ${e instanceof Error ? e.message : String(e)}\n`); process.exitCode = 1; } };

export function registerScheduleCommand(program: Command): void {
  const cmd = program.command('schedule').description('Run a scan or review every day or week and see what changed since last time');

  cmd.command('add <capability>')
    .description('Schedule a report, for example: nowaikit schedule add scan-health --every monday --at 07:30')
    .option('-e, --every <when>', 'day, week, or a weekday such as monday', 'week')
    .option('--at <time>', '24-hour time', '07:00')
    .option('-n, --name <name>', 'Name of the schedule (default: capability and instance)')
    .option('-i, --instance <name>', 'ServiceNow instance name')
    .option('-p, --provider <provider>', 'LLM provider (default: the one saved in setup)')
    .option('-m, --model <model>', 'LLM model name')
    .option('--format <format>', 'pdf, pptx, docx or md', 'pdf')
    .option('--folder <path>', 'Where the reports are saved (default: "NowAIKit Reports" in your home folder)')
    .option('-a, --arg <key=value>', 'Skill argument, repeatable', collect, {})
    .option('--brand-company <name>', 'White-label company name for the reports')
    .option('--brand-color <hex>', 'White-label accent colour (hex, e.g. #2563EB)')
    .option('--brand-logo <file>', 'PNG logo file for the report cover')
    .action(guard(async (capability: string, o: { every: string; at: string; name?: string; instance?: string; provider?: string; model?: string; format: string; folder?: string; arg: Record<string, string>; brandCompany?: string; brandColor?: string; brandLogo?: string }) => {
      const { schedulable } = await import('../schedule/run.js');
      const names = schedulable();
      if (!names.includes(capability)) throw new Error(`"${capability}" cannot be scheduled. Only scans and reviews can, because they never change anything: ${names.join(', ')}`);
      if (o.arg['run_scan']) throw new Error('A schedule cannot start an Instance Scan, because that writes scan results. Schedule the scan in ServiceNow and the report here.');
      const format = o.format.toLowerCase();
      if (!['pdf', 'pptx', 'docx', 'md'].includes(format)) throw new Error('The format is pdf, pptx, docx or md.');
      const config = loadConfig(); const instance = o.instance || config.defaultInstance || Object.keys(config.instances)[0];
      if (!instance || !config.instances[instance]) throw new Error(o.instance ? `There is no instance called "${o.instance}". See "nowaikit instances list".` : 'No instance is set up yet. Run "nowaikit setup" first.');
      // The scheduler does not see keys that only exist in this terminal, so look at what is saved.
      const llm = resolveLlm({ provider: o.provider, model: o.model }, config.instances[instance], {});
      if (!llm.ready) throw new Error(`No key is saved for ${llm.config.provider}. Run "nowaikit setup" to save one, or pick a provider without a key, such as -p ollama or -p claude-cli.`);
      const name = cleanName(o.name || `${capability}-${instance}`);
      if (loadSchedules().some((s) => s.name === name)) throw new Error(`There already is a schedule called "${name}". Remove it first, or give this one another --name.`);
      const folder = o.folder ? resolve(o.folder) : join(homedir(), 'NowAIKit Reports', name);
      if (loadSchedules().some((s) => resolve(s.folder) === folder)) throw new Error('Another schedule already saves its reports in that folder. Give this one its own.');
      const logo = o.brandLogo || process.env['NOWAIKIT_REPORT_LOGO'];
      if (logo && !existsSync(logo)) throw new Error(`The logo file was not found: ${logo}`);
      const brand = Object.fromEntries(Object.entries({
        NOWAIKIT_REPORT_COMPANY: o.brandCompany || process.env['NOWAIKIT_REPORT_COMPANY'], NOWAIKIT_REPORT_ACCENT: o.brandColor || process.env['NOWAIKIT_REPORT_ACCENT'],
        NOWAIKIT_REPORT_LOGO: logo && resolve(logo), NOWAIKIT_REPORT_FOOTER: process.env['NOWAIKIT_REPORT_FOOTER'],
      }).filter((e): e is [string, string] => !!e[1]));
      const s: Schedule = { name, capability, instance, ...parseWhen(o.every, o.at), format: format as Schedule['format'], args: o.arg, ...(o.provider ? { provider: o.provider } : {}), ...(o.model ? { model: o.model } : {}), folder, created: new Date().toISOString(), ...(Object.keys(brand).length ? { brand } : {}) };
      install(s, stableNode(), cliPath());
      saveSchedules([...loadSchedules(), s]);
      console.log(`\n  Scheduled "${name}": ${capability} on ${instance}. ${describeWhen(s)}.`);
      console.log(`  Reports are saved in ${folder}`);
      console.log(`  The computer has to be on at that time. Try it now with: nowaikit schedule run ${name}`);
      if (process.platform === 'darwin' && ['Desktop', 'Documents', 'Downloads'].some((d) => folder.startsWith(join(homedir(), d) + sep))) console.log('  macOS protects that folder, so it may ask for permission or refuse. A folder outside Desktop, Documents and Downloads avoids that.');
      console.log('');
    }));

  cmd.command('list').alias('ls').description('Show the schedules and how the last run went').option('--json', 'Output as JSON').action(guard((o: { json?: boolean }) => {
    const all = loadSchedules();
    if (o.json) { console.log(JSON.stringify(all, null, 2)); return; }
    if (!all.length) { console.log('\n  Nothing is scheduled. Example: nowaikit schedule add scan-health --every monday --at 07:30\n'); return; }
    for (const s of all) console.log(`\n  ${s.name}\n    ${s.capability} on ${s.instance}. ${describeWhen(s)}.\n    Last run: ${s.last_run ? `${s.last_run.slice(0, 16).replace('T', ' ')} UTC, ${s.last_result}` : 'not yet'}\n    ${s.folder}`);
    console.log('');
  }));

  cmd.command('run <name>').description('Run a schedule now').action(guard(async (name: string) => {
    const { runSchedule } = await import('../schedule/run.js');
    const r = await runSchedule(name, loadConfig().instances, (m) => { if (process.stdout.isTTY) console.log(`  ${m}`); });
    const c = r.changes;
    console.log(`\n  ${c ? `Since ${c.since}: ${c.new.length} new, ${c.resolved.length} no longer reported, ${c.still_open} still open.` : r.unreadable ? 'Saved, but the findings had no severity labels, so nothing could be compared. A larger model usually fixes that.' : 'First run saved. The next one shows what changed.'}`);
    console.log(`  ${r.file}\n`);
  }));

  cmd.command('remove <name>').alias('rm').description('Stop a schedule. Its reports are kept.').action(guard((given: string) => {
    const name = cleanName(given);
    const all = loadSchedules(); const s = all.find((x) => x.name === name);
    if (!s) throw new Error(`There is no schedule called "${name}".`);
    uninstall(name); saveSchedules(all.filter((x) => x.name !== name));
    console.log(`\n  Removed "${name}".${existsSync(s.folder) ? ` Its reports are still in ${s.folder}` : ''}\n`);
  }));
}
