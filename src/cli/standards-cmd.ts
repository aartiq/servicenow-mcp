/** "nowaikit standards": the team's naming and coding rules. */
import { existsSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { STANDARDS_TEMPLATE, loadStandards, standardsPaths } from '../standards/index.js';

export function registerStandardsCommand(program: Command): void {
  const cmd = program.command('standards').description('Your team\'s naming and coding rules, used by every build and review');

  cmd.command('init').description('Start a standards file in this folder').option('-f, --file <path>', 'Where to write it', 'nowaikit.standards.md').action((o: { file: string }) => {
    const file = resolve(o.file);
    if (existsSync(file)) { console.error(`\n  ${file} is already there. Nothing was changed.\n`); process.exitCode = 1; return; }
    writeFileSync(file, STANDARDS_TEMPLATE);
    console.log(`\n  Wrote ${file}\n  Replace the examples with your own rules. Builds and reviews use them from now on.\n`);
    if (file !== join(process.cwd(), 'nowaikit.standards.md')) console.log(`  Point NowAIKit to it with NOWAIKIT_STANDARDS_FILE=${file}\n`);
  });

  cmd.command('show').description('Show the rules in use and which ones are tested automatically').action(() => {
    const s = loadStandards();
    if (!s) { console.log(`\n  No standards file found. Looked in:\n${standardsPaths().map((p) => `    ${p}`).join('\n')}\n  Start one with: nowaikit standards init\n`); return; }
    console.log(`\n  ${s.file}\n`);
    for (const r of s.rules) console.log(`  ${r.id}  ${r.text}${r.checks.length ? '  (tested automatically)' : ''}`);
    for (const p of s.problems) console.log(`  Problem: ${p}`);
    if (!s.rules.length) console.log('  No rules found. A rule looks like "- NAM-01: Script includes start with our prefix."');
    if (!s.rules.length || s.problems.length) process.exitCode = 1;
    console.log('');
  });

  cmd.command('check <updateSetId>').description('Test everything in an update set against the rules. Exits with 1 when a rule is broken.').option('-i, --instance <name>', 'ServiceNow instance name').option('--json', 'Output as JSON').action(async (id: string, o: { instance?: string; json?: boolean }) => {
    try {
      const { createClientFromConfig } = await import('../direct/executor.js');
      const { executeStandardsToolCall } = await import('../tools/standards.js');
      const r = await executeStandardsToolCall(createClientFromConfig(o.instance).client, 'check_team_standards', { update_set_id: id });
      if (o.json) console.log(JSON.stringify(r, null, 2));
      else {
        console.log(`\n  ${r.update_set}: ${r.records_checked} records checked, ${r.broken_rules} broken rule${r.broken_rules === 1 ? '' : 's'}`);
        for (const f of r.records) for (const b of f.broken) console.log(`\n  ${b.rule}  ${f.table} "${f.name}"\n    ${b.text}\n    ${b.field}: ${b.found}`);
        for (const n of r.notes ?? []) console.log(`\n  ${n}`);
        console.log('');
      }
      if (r.broken_rules) process.exitCode = 1;
    } catch (e) { console.error(`\n  ${e instanceof Error ? e.message : String(e)}\n`); process.exitCode = 2; }
  });
}
