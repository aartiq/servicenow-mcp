import { describe, it, expect } from 'vitest';
import { parseMarkdown } from '../../src/reports/parser.js';
import { findAllEntityMatches } from '../../src/reports/brand.js';
import { markdownBlocks, reportSections } from '../../src/reports/blocks.js';

const SAMPLE_MARKDOWN = `# Instance Health Scan

## Executive Summary

This report provides a comprehensive health assessment of the development instance.

- Critical issues: 2
- Warnings: 3
- Informational: 1
- Overall health: Degraded

## 1. System Properties

System properties are configured correctly.

[INFO] System Properties — All core system properties are within expected ranges
  Evidence: 15 properties checked, all within bounds
  Impact: None
  Recommendation: Continue monitoring

## 2. Plugin Status

| Plugin | Status | Version |
|--------|--------|---------|
| ITSM   | Active | 3.2.1   |
| CMDB   | Active | 2.8.0   |

[CRITICAL] Plugin Health — Deprecated plugin "legacy_integration" is still active
  Evidence: Plugin has been deprecated since Orlando release
  Impact: Security vulnerabilities and performance degradation
  Recommendation: Deactivate and migrate to Flow Designer integrations

[HIGH] Plugin Conflicts — ITSM and custom app have conflapping business rules
  Evidence: 3 business rules fire on same table/event
  Impact: Potential data inconsistency
  Recommendation: Review and consolidate overlapping rules

## 3. Scheduled Jobs

[CRITICAL] Job Failures — 5 scheduled jobs have failed in the last 24 hours
  Evidence: Jobs: cleanup_audit, sync_cmdb, email_notify, report_gen, cache_clear
  Impact: Stale data and missed notifications
  Recommendation: Review job logs and fix root causes immediately

[MEDIUM] Job Overlap — 3 heavy jobs scheduled at same time (02:00)
  Evidence: cleanup_audit, sync_cmdb, report_gen all at 02:00
  Impact: Resource contention and slower execution
  Recommendation: Stagger heavy jobs by 30-minute intervals

[LOW] Missing Run-As — 2 custom jobs run as admin user
  Evidence: custom_sync and custom_export have no dedicated service account
  Impact: Audit trail shows admin instead of service account
  Recommendation: Create service accounts for automated jobs
`;

const OPTIONS = {
  title: 'Instance Health Scan',
  capability: 'scan-health',
  instanceName: 'dev',
  instanceUrl: 'https://dev12345.service-now.com',
};

describe('parseMarkdown', () => {
  it('extracts sections from markdown', () => {
    const result = parseMarkdown(SAMPLE_MARKDOWN, OPTIONS);
    expect(result.sections.length).toBeGreaterThanOrEqual(3);
    expect(result.sections.map(s => s.title)).toContain('System Properties');
    expect(result.sections.map(s => s.title)).toContain('Plugin Status');
    expect(result.sections.map(s => s.title)).toContain('Scheduled Jobs');
  });

  it('extracts findings with correct severities', () => {
    const result = parseMarkdown(SAMPLE_MARKDOWN, OPTIONS);
    expect(result.findings.length).toBe(6);

    const critical = result.findings.filter(f => f.severity === 'critical');
    expect(critical.length).toBe(2);

    const high = result.findings.filter(f => f.severity === 'high');
    expect(high.length).toBe(1);

    const medium = result.findings.filter(f => f.severity === 'medium');
    expect(medium.length).toBe(1);

    const low = result.findings.filter(f => f.severity === 'low');
    expect(low.length).toBe(1);

    const info = result.findings.filter(f => f.severity === 'info');
    expect(info.length).toBe(1);
  });

  it('computes severity counts correctly', () => {
    const result = parseMarkdown(SAMPLE_MARKDOWN, OPTIONS);
    expect(result.metrics.severityCounts.critical).toBe(2);
    expect(result.metrics.severityCounts.high).toBe(1);
    expect(result.metrics.severityCounts.medium).toBe(1);
    expect(result.metrics.severityCounts.low).toBe(1);
    expect(result.metrics.severityCounts.info).toBe(1);
    expect(result.metrics.totalFindings).toBe(6);
  });

  it('detects overall health status', () => {
    const result = parseMarkdown(SAMPLE_MARKDOWN, OPTIONS);
    expect(result.metrics.overallHealth).toBe('degraded');
  });

  it('extracts executive summary', () => {
    const result = parseMarkdown(SAMPLE_MARKDOWN, OPTIONS);
    expect(result.executiveSummary).toContain('comprehensive health assessment');
  });

  it('extracts tables from markdown', () => {
    const result = parseMarkdown(SAMPLE_MARKDOWN, OPTIONS);
    const pluginSection = result.sections.find(s => s.title === 'Plugin Status');
    expect(pluginSection).toBeDefined();
    expect(pluginSection!.tables.length).toBe(1);
    expect(pluginSection!.tables[0].headers).toEqual(['Plugin', 'Status', 'Version']);
    expect(pluginSection!.tables[0].rows.length).toBe(2);
  });

  it('enriches findings with evidence, impact, recommendation', () => {
    const result = parseMarkdown(SAMPLE_MARKDOWN, OPTIONS);
    const criticalFinding = result.findings.find(f => f.title.includes('Plugin Health'));
    expect(criticalFinding).toBeDefined();
    expect(criticalFinding!.evidence).toContain('deprecated since Orlando');
    expect(criticalFinding!.impact).toContain('Security vulnerabilities');
    expect(criticalFinding!.recommendation).toContain('Deactivate');
  });

  it('computes category breakdown', () => {
    const result = parseMarkdown(SAMPLE_MARKDOWN, OPTIONS);
    expect(Object.keys(result.metrics.categoryBreakdown).length).toBeGreaterThanOrEqual(2);
  });

  it('sets metadata correctly', () => {
    const result = parseMarkdown(SAMPLE_MARKDOWN, OPTIONS);
    expect(result.title).toBe('Instance Health Scan');
    expect(result.capability).toBe('scan-health');
    expect(result.instanceName).toBe('dev');
    expect(result.instanceUrl).toBe('https://dev12345.service-now.com');
    expect(result.scanDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('preserves raw markdown', () => {
    const result = parseMarkdown(SAMPLE_MARKDOWN, OPTIONS);
    expect(result.rawMarkdown).toBe(SAMPLE_MARKDOWN);
  });

  it('handles empty markdown gracefully', () => {
    const result = parseMarkdown('', OPTIONS);
    expect(result.sections).toEqual([]);
    expect(result.findings).toEqual([]);
    expect(result.metrics.totalFindings).toBe(0);
  });
});

describe('tables with empty cells', () => {
  it('keeps one cell per header so the PDF never gets an undefined cell', async () => {
    const { parseMarkdown } = await import('../../src/reports/parser.js');
    const md = ['## Metrics', '', '| Metric | Result | Note |', '|---|---|---|', '| A | 50% | |', '| B | | x |', '| C | 1 | a | b |', ''].join('\n');
    const d = parseMarkdown(md, { title: 't', capability: 'csdm-data-foundations', instanceName: 'i', instanceUrl: 'https://x.service-now.com' });
    const t = d.sections[0]!.tables[0]!;
    expect(t.headers).toEqual(['Metric', 'Result', 'Note']);
    expect(t.rows).toEqual([['A', '50%', ''], ['B', '', 'x'], ['C', '1', 'a | b']]);
  });
});

describe('executive summary and long ids', () => {
  it('skips code fences and rule lines in the summary', async () => {
    const { parseMarkdown } = await import('../../src/reports/parser.js');
    const md = ['# Report', '', '```', 'INSTANCE SCAN REPORT', '====', '```', '', 'The instance has 10 findings.', '', '## Detail', 'x'].join('\n');
    const d = parseMarkdown(md, { title: 't', capability: 'scan-instance', instanceName: 'i', instanceUrl: 'https://x.service-now.com' });
    expect(d.executiveSummary).not.toMatch(/```|====/);
  });
  it('lets long ids and URLs wrap, and a link keeps its full target', async () => {
    const { breakLongTokens, linkifyTextPdf } = await import('../../src/reports/brand.js');
    const id = '40922277ff013210c2f5ffffffffff0c';
    expect(breakLongTokens(`Suite ${id}`)).toContain('​');
    const url = `https://x.service-now.com/scan_check_list.do?sysparm_query=active=true^sys_id=${id}`;
    const [run] = linkifyTextPdf(url, 'https://x.service-now.com');
    expect(run.link).toBe(url);
    expect(run.text.replace(/\u200B/g, '')).toBe(url);
    expect(Math.max(...run.text.split('\u200B').map((p: string) => p.length))).toBeLessThanOrEqual(20);
  });
});

describe('numbered executive summary headings', () => {
  it('finds "## 1. Executive summary with the score"', async () => {
    const { parseMarkdown } = await import('../../src/reports/parser.js');
    const md = ['# Report', 'Instance: demo2.', '', '## 1. Executive summary with the score', 'Score: 55/100', 'The CMDB is half way there.', '', '## 2. Detail', 'x'].join('\n');
    const d = parseMarkdown(md, { title: 't', capability: 'csdm-data-foundations', instanceName: 'i', instanceUrl: 'https://x.service-now.com' });
    expect(d.executiveSummary).toBe('The CMDB is half way there.');
    expect(d.metrics.score).toBe(55);
  });
});

describe('scores in the text', () => {
  const options = { title: 't', capability: 'c', instanceName: 'i', instanceUrl: 'https://x.service-now.com' };
  it('shows a score once, in its own place', async () => {
    const { parseMarkdown } = await import('../../src/reports/parser.js');
    const d = parseMarkdown('# Scan\n\nScore: 62/100\n\n## Executive Summary\n\nAll fine.\n\n- Area score: Jobs 48/100\n- Fix the jobs\n', options);
    expect(d.executiveSummary).toBe('All fine.\n\n- Fix the jobs');
    expect(d.sections.map((x) => x.title)).toEqual(['Executive Summary']);
    expect(d.sections.some((x) => x.content.includes('62/100') || x.content.includes('48/100'))).toBe(false);
    expect(d.metrics).toMatchObject({ score: 62, areaScores: [{ area: 'Jobs', score: 48 }] });
  });
  it('keeps the scores of later chapters in a combined report', async () => {
    const { parseMarkdown } = await import('../../src/reports/parser.js');
    const d = parseMarkdown('# A\n\nScore: 62/100\n\n# B\n\nScore: 40/100\n', options);
    expect(d.sections[1]!.content).toContain('Score: 40/100');
  });
});

describe('column widths of data tables', () => {
  it('gives every column its longest word and the rest to the longest text', async () => {
    const { columnShares } = await import('../../src/reports/blocks.js');
    const shares = columnShares({ headers: ['Table', 'Records', 'Notes'], rows: [['cmdb_ci', '1204', 'Check with the owner before you clean up']] }, 100);
    expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(shares[2]).toBeGreaterThan(shares[0]! * 2);
    expect(shares[1]! * 100).toBeGreaterThanOrEqual(10);
    expect(columnShares({ headers: ['A', 'B'], rows: [['1', '2']] }, 100)).toEqual([0.5, 0.5]);
  });
});

describe('a summary with a table and a long list', () => {
  const options = { title: 't', capability: 'c', instanceName: 'i', instanceUrl: 'https://x.service-now.com' };
  const md = ['# Scan', '', '## Executive Summary', '', '**Overall health:** Degraded', '', '| Severity | Count |', '|---|---|', '| High | 5 |', '| Low | 6 |', '',
    'The instance is up.', '', 'Fix these first:', '', ...Array.from({ length: 12 }, (_, i) => `${i + 1}. Thing ${i + 1}`), '', '| Area | Owner |', '|---|---|', '| Jobs | Platform |', '', '## Detail', '', 'Text.'].join('\n');

  it('keeps the paragraphs and the whole list, and leaves the table and the health badge out of the text', () => {
    const d = parseMarkdown(md, options);
    expect(d.metrics.overallHealth).toBe('degraded');
    expect(d.executiveSummary).not.toMatch(/\||Overall health/);
    const blocks = markdownBlocks(d.executiveSummary);
    expect(blocks.map((b) => b.type)).toEqual(['p', 'p', ...blocks.slice(2).map(() => 'ol')]);
    expect(blocks.flatMap((b) => ('items' in b ? b.items : []))).toHaveLength(12);
  });

  it('shows a table of the summary, except the severity counts the report draws itself', () => {
    const sections = reportSections(parseMarkdown(md, options));
    expect(sections.flatMap((s) => s.section.tables.map((t) => t.headers.join()))).toEqual(['Area,Owner']);
  });
});


describe('links to tables', () => {
  it('links table names, not ordinary words or system columns', () => {
    const text = 'Two tasks, three incidents and problematic problems by sys_id and sys_created_on in incident_task, sys_user, cmdb_ci and change_request.';
    expect(findAllEntityMatches(text, 'https://x.service-now.com').map((m) => m.text)).toEqual(['incident_task', 'sys_user', 'cmdb_ci', 'change_request']);
  });
});

describe('the order of a section', () => {
  const options = { title: 't', capability: 'c', instanceName: 'i', instanceUrl: 'https://x.service-now.com' };
  it('keeps text, tables and findings where they were written, and goes on with a numbered list', () => {
    const md = ['# R', '## 1. A', 'Totals:', '', '| K | V |', '|---|---|', '| a | 1 |', '', 'After the table.', '', '- [HIGH] Broken thing - it broke', '', '1. One', '2. Two', '- sub', '3. Three'].join('\n');
    const flow = reportSections(parseMarkdown(md, options)).find((s) => s.section.title === 'A')!.flow;
    expect(flow.map((b) => b.type)).toEqual(['p', 'table', 'p', 'findings', 'ol', 'ul', 'ol']);
    expect(flow.at(-1)).toEqual({ type: 'ol', items: ['Three'], start: 3 });
  });
});
