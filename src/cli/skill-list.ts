/** The AI skills grouped by category, read from the live catalog so no printed list can fall behind it. */
import { getCapabilityMeta } from '../prompts/index.js';

const GROUPS = [
  { category: 'scan', label: 'Scan & Monitor' },
  { category: 'review', label: 'Review & Audit' },
  { category: 'build', label: 'Build & Generate' },
  { category: 'ops', label: 'Operations' },
  { category: 'docs', label: 'Documentation' },
] as const;

export function skillGroups(): Array<{ label: string; names: string[] }> {
  const all = getCapabilityMeta();
  return GROUPS
    .map(({ category, label }) => ({ label, names: all.filter((c) => c.category === category).map((c) => c.name) }))
    .filter((g) => g.names.length > 0);
}
