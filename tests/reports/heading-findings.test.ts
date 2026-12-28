import { describe, it, expect } from 'vitest';
import { parseMarkdown } from '../../src/reports/parser.js';

const parse = (md: string) => parseMarkdown(md, { title: 'Instance Health Report', capability: 'scan-health', instanceName: 'dev', instanceUrl: 'https://x.service-now.com' });

describe('findings written as headings', () => {
  const md = ['# Instance Health Report', '', '**Instance:** dev', '', '## Executive summary', 'Two areas need work.', '', '## Findings',
    '### [CRITICAL] Rules query inside loops', '- **Finding:** 14 rules do it.', '- **Impact:** Slow saves.', '- **Recommendation:** Use one aggregate.', '',
    '### 2. High: Duplicate computers', '', 'Extra words stay in the report.', '**Evidence:** 1,204 records.', '', '## Next steps', '1. Fix the rules.'].join('\n');

  it('counts them and reads their details', () => {
    const r = parse(md);
    expect(r.metrics.severityCounts).toMatchObject({ critical: 1, high: 1, medium: 0 });
    expect(r.findings[0]).toMatchObject({ title: 'Rules query inside loops', description: '14 rules do it.', impact: 'Slow saves.', recommendation: 'Use one aggregate.', category: 'Findings' });
    expect(r.findings[1]).toMatchObject({ severity: 'high', title: 'Duplicate computers', evidence: '1,204 records.' });
    expect(r.sections.find((s) => s.title === 'Findings')!.content).toContain('Extra words stay');
  });

  it('does not repeat the report title as an empty chapter, and keeps the chapters after a finding', () => {
    expect(parse(md).sections.map((s) => s.title)).toEqual(['Executive summary', 'Findings', 'Next steps']);
  });

  it('keeps a title chapter that says something', () => {
    expect(parse('# Report\nReal words here.\n\n## Next\nMore.').sections.map((s) => s.title)).toEqual(['Report', 'Next']);
  });

  it('keeps every chapter name of a combined report', () => {
    expect(parse('# Health\n\nScore: 62/100\n\n# Security\n\nScore: 40/100\n').sections.map((s) => s.title)).toEqual(['Health', 'Security']);
  });

  it('does not take a severity heading without a title, or a chapter about priorities, for a finding', () => {
    const r = parse('## [HIGH]\nText\n\n## High availability\nText\n\n### Critical: Backup fails\n- **Impact:** Loss.');
    expect(r.findings.map((f) => f.title)).toEqual(['Backup fails']);
    expect(r.sections.map((s) => s.title)).toContain('High availability');
  });
});
