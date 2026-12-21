import fs from 'node:fs';
// Writes one SKILL.md per Apex capability (src/prompts/capabilities) into the given folder.
// Needs a build first (npm run build). Usage: node scripts/gen-apex-skills.mjs <out-dir>
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const OUT = process.argv[2];
if (!OUT) { console.error('usage: gen-apex-skills.mjs <out-dir>'); process.exit(1); }
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'prompts', 'capabilities');
const rows = [];
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
  const m = await import(`${dir}/${f}`);
  const c = m.default || Object.values(m).find((v) => v && v.buildPrompt);
  const args = Object.fromEntries((c.arguments || []).map((a) => [a.name, `{${a.name}}`]));
  const msgs = c.buildPrompt(args);
  const text = (Array.isArray(msgs) ? msgs : [msgs]).map((x) => (x?.content?.text ?? (typeof x === 'string' ? x : ''))).join('\n\n').trim();
  const desc = c.description.replace(/\s+/g, ' ').replace(/"/g, "'");
  const argLines = (c.arguments || []).length
    ? '\n## Inputs\n\nAsk the user for these if they did not give them:\n\n' + c.arguments.map((a) => `- **${a.name}**${a.required ? ' (required)' : ''}: ${a.description}`).join('\n') + '\n'
    : '';
  const tools = (c.recommendedTools || []).length ? `\n## NowAIKit tools this skill uses\n\n${c.recommendedTools.map((t) => '`' + t + '`').join(', ')}\n` : '';
  const body = `---\nname: nowaikit-${c.name}\ndescription: "${c.title}. ${desc}. Uses the NowAIKit MCP server for live ServiceNow data."\n---\n\n# ${c.title}\n\nThis skill needs the NowAIKit connector or the NowAIKit plugin connected to your ServiceNow instance. It works read-only unless the user has enabled writes.\n${argLines}${tools}\n## Instructions\n\n${text.replace(/^# Capability: [^\n]*\n+/, '')}\n`;
  // Directory copy only: the Claude plugin directory refuses command-line options, template variables and
  // install wording in skill text, so those phrases are reworded here. The product prompts are unchanged.
  const DIRECTORY_SAFE = [
    [/ \(for example with the scan-instance skill and `--run-scan`\)/g, ' (for example with the scan-instance skill)'],
    [/NEDS CSS custom properties \(e\.g\., `--now-color--primary-1`, `--now-font-size--md`\)/g, 'the NEDS CSS custom properties (the now-color and now-font-size families)'],
    [/\(install, upgrade, manual\)/g, '(first deployment, upgrade or on demand)'],
    [/\(e\.g\., Retired operational status but Installed install status\)/g, '(e.g., an operational status of Retired while the asset is still recorded as in service)'],
    [/`\$\{scope\}_table_name`, `\$\{scope\}\.RoleName`/g, '`<scope>_table_name`, `<scope>.RoleName`'],
    [/use `\$\{gs\.getMessage\("key"\)\}` in server script or `\{\{::c\.data\.translatedLabel\}\}`(?:,|\s*\u2014)\s*never hardcode user-facing strings\./g,
      'call `gs.getMessage("key")` in the server script and pass the text to the template through `data` (for example `{{::c.data.translatedLabel}}`). Never hardcode user-facing strings.'],
  ];
  const directorySafe = (t) => DIRECTORY_SAFE.reduce((acc, [re, to]) => acc.replace(re, to), t);
  const clean = (t) => directorySafe(t).replace(/(\d)\s*\u2013\s*(\d)/g, '$1 to $2').replace(/\s+\u2014\s+/g, ', ').replace(/\u2014/g, ', ').replace(/\s+\u2013\s+/g, ', ').replace(/\u2013/g, ' to ');
  const d = `${OUT}/nowaikit-${c.name}`; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/SKILL.md`, clean(body));
  rows.push(`${c.category.padEnd(7)} ${c.name.padEnd(26)} ${String(body.length).padStart(6)} chars`);
}
console.log(rows.sort().join('\n')); console.log('total', rows.length);
