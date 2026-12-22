import fs from 'node:fs';
// Writes one SKILL.md per Apex capability (src/prompts/capabilities) into the given folder, plus the
// curated skills with no Apex equivalent, all reworded for the Claude plugin directory
// (scripts/lib/directory-safe.mjs). The product prompts are unchanged.
// Needs a build first (npm run build). Usage: node scripts/gen-apex-skills.mjs <out-dir>
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { directorySafe, findRefused } from './lib/directory-safe.mjs';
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
  const d = `${OUT}/nowaikit-${c.name}`; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(`${d}/SKILL.md`, directorySafe(body));
  rows.push(`${c.category.padEnd(7)} ${c.name.padEnd(26)} ${String(body.length).padStart(6)} chars`);
}
for (const name of ['servicenow-flow-debugger', 'servicenow-update-set-review']) {
  const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'skills', name, 'SKILL.md');
  fs.mkdirSync(`${OUT}/${name}`, { recursive: true }); fs.writeFileSync(`${OUT}/${name}/SKILL.md`, directorySafe(fs.readFileSync(src, 'utf8')));
  rows.push(`curated ${name}`);
}
let refused = 0;
for (const s of fs.readdirSync(OUT)) {
  for (const h of findRefused(fs.readFileSync(`${OUT}/${s}/SKILL.md`, 'utf8'))) { refused++; console.error(`${s}:${h.line} [${h.rule}] ${h.text}`); }
}
if (refused) { console.error(`${refused} line(s) the plugin directory would refuse`); process.exitCode = 1; }
console.log(rows.sort().join('\n')); console.log('total', rows.length);
