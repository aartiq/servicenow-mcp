/** One run of a scheduled report: gather, write, compare with the run before, save. */
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InstanceConfig } from '../cli/config-store.js';
import { resolveLlm } from '../cli/llm-config.js';
import { executeDirectly } from '../direct/executor.js';
import { getCapabilityMeta } from '../prompts/index.js';
import { findingsRegister, generateReport, parseMarkdown } from '../reports/index.js';
import { changesMarkdown, compareRegisters, type Changes, type Register } from './compare.js';
import { cleanName, lastRegister, loadSchedules, saveSchedules, stamp, type Schedule } from './index.js';

/** Only capabilities that read. A schedule has nobody there to confirm a change. */
export function schedulable(): string[] {
  return getCapabilityMeta().filter((c) => c.category === 'scan' || c.category === 'review').map((c) => c.name).sort();
}

/** The report with the changes section straight after its title. */
export function withChanges(content: string, changes: Changes | null): string {
  const title = /^\s*#\s+[^\n]+\n/.exec(content);
  const at = title ? title[0].length : 0;
  return `${content.slice(0, at)}${at ? '\n' : ''}${changesMarkdown(changes)}\n${content.slice(at).replace(/^\n+/, '')}`;
}

/** Save one finished report in the schedule's folder and say what changed. */
export async function saveRun(s: Schedule, content: string, instanceUrl: string, when = new Date()): Promise<{ file: string; changes: Changes | null }> {
  mkdirSync(s.folder, { recursive: true, mode: 0o700 });
  const title = getCapabilityMeta().find((m) => m.name === s.capability)?.title || s.capability;
  const meta = { title, capability: s.capability, instanceName: s.instance, instanceUrl };
  const register = findingsRegister(parseMarkdown(content, meta));
  const now = register.json as unknown as Register;
  const id = stamp(when);
  const before = lastRegister(s.folder, id, s) as Register | null;
  const changes = before ? compareRegisters(before, now) : null;
  const text = withChanges(content, changes);
  const base = join(s.folder, id); const file = `${base}.${s.format}`;
  if (s.format === 'md') {
    writeFileSync(file, text, { mode: 0o600 });
    writeFileSync(`${base}.findings.csv`, register.csv, { mode: 0o600 });
  } else {
    const made = await generateReport(text, s.format, { ...meta, outputDir: s.folder });
    renameSync(made.filePath, file);
    if (made.registerPaths && existsSync(made.registerPaths.csv)) renameSync(made.registerPaths.csv, `${base}.findings.csv`);
    if (made.registerPaths && existsSync(made.registerPaths.json)) renameSync(made.registerPaths.json, `${base}.findings.json`);
  }
  // The register is the memory of the next run, so it always holds this run's own findings.
  writeFileSync(`${base}.findings.json`, JSON.stringify(now, null, 2), { mode: 0o600 });
  return { file, changes };
}

export async function runSchedule(given: string, instances: Record<string, InstanceConfig>, onProgress?: (m: string) => void): Promise<{ file: string; changes: Changes | null }> {
  const name = cleanName(given);
  const s = loadSchedules().find((x) => x.name === name);
  if (!s) throw new Error(`There is no schedule called "${name}". See "nowaikit schedule list".`);
  const note = (result: string) => saveSchedules(loadSchedules().map((x) => (x.name === name ? { ...x, last_run: new Date().toISOString(), last_result: result } : x)));
  try {
    const inst = instances[s.instance];
    if (!inst) throw new Error(`The instance "${s.instance}" is no longer set up.`);
    if (!schedulable().includes(s.capability)) throw new Error(`"${s.capability}" cannot run on a schedule.`);
    const llm = resolveLlm({ provider: s.provider, model: s.model }, inst);
    if (!llm.ready) throw new Error(`No key is saved for ${llm.config.provider}. Run "nowaikit setup" to save one.`);
    // The scheduler does not see the settings of a terminal, so the branding was kept with the schedule.
    Object.assign(process.env, s.brand ?? {});
    const result = await executeDirectly({ capability: s.capability, args: s.args, instance: s.instance, llmConfig: llm.config, onProgress });
    const saved = await saveRun(s, result.content, inst.instanceUrl);
    note(saved.changes ? `${saved.changes.new.length} new, ${saved.changes.resolved.length} no longer reported, ${saved.changes.still_open} still open` : 'first run saved');
    return saved;
  } catch (e) {
    note(`failed: ${(e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200)}`);
    throw e;
  }
}
