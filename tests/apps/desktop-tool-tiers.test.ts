import { describe, expect, it } from 'vitest';
import { TOOL_DEFINITIONS, TOOL_TIERS } from '../../desktop/renderer/src/tools-data.js';
import { tiersFor } from '../../src/tools/tiers.js';

describe('the tool list in the desktop app', () => {
  it('shows what the server enforces for every tool', () => {
    for (const { name } of TOOL_DEFINITIONS) expect([name, TOOL_TIERS[name] ?? ['read']]).toEqual([name, tiersFor(name).includes('read') ? ['read'] : tiersFor(name)]);
    expect(TOOL_TIERS.create_record).toEqual(['write']);
  });
});
