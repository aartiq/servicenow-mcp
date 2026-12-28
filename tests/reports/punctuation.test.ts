import { describe, expect, it } from 'vitest';
import { plainPunctuation } from '../../src/reports/punctuation.js';
import { parseMarkdown } from '../../src/reports/parser.js';

describe('plainPunctuation', () => {
  it.each([
    ['## Phase 1 — Quick wins', '## Phase 1: Quick wins'],
    ['- **Owner** — the platform team', '- **Owner**: the platform team'],
    ['Two rules clash — both fire on insert — so fix one.', 'Two rules clash, both fire on insert, so fix one.'],
    ['Plan 5–10 days, or 24 – 48 hours', 'Plan 5 to 10 days, or 24 to 48 hours'],
    ['| Rule | — | 3 |', '| Rule | - | 3 |'],
    ['one—two', 'one, two'],
    ['well-known low-risk change', 'well-known low-risk change'],
  ])('%s', (from, to) => expect(plainPunctuation(from)).toBe(to));

  it('leaves code alone', () => {
    const md = 'Use `a — b`.\n```js\n// one — two\n```';
    expect(plainPunctuation(md)).toBe(md);
  });

  it('leaves languages where the dash is grammar', () => {
    for (const t of ['Москва — столица России.', '问题很多——需要修复。']) expect(plainPunctuation(t)).toBe(t);
  });

  it('keeps the title and description of a finding apart', () => {
    const md = '## Findings\n- [HIGH] ACL-01 Open table — anyone can read it';
    const f = parseMarkdown(plainPunctuation(md), { title: 't', capability: 'c', instanceName: 'i', instanceUrl: 'https://i.service-now.com' }).findings[0];
    expect(f.title).toBe('Open table');
    expect(f.description).toBe('anyone can read it');
  });
});
