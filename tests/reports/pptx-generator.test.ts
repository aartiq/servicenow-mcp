import { describe, it, expect, afterEach } from 'vitest';
import { generatePptx } from '../../src/reports/pptx-generator.js';
import { parseMarkdown } from '../../src/reports/parser.js';
import { existsSync, unlinkSync, readFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import JSZip from 'jszip';

const SAMPLE_MARKDOWN = `# Security Audit Report

## Executive Summary

Overall health: Critical

## 1. ACL Coverage

[CRITICAL] Missing ACLs — 12 tables have no ACL protection
  Evidence: Tables: x_custom_*, sys_user_session
  Impact: Unauthorized data access possible
  Recommendation: Create record-level ACLs for each table

[HIGH] Overly Permissive — admin role has wildcard access
  Impact: Potential privilege escalation

## 2. Script Security

[HIGH] Injection Risk — 3 business rules use eval()
  Evidence: BR: calculate_fields, dynamic_query, script_runner
  Recommendation: Replace eval() with GlideRecord or GlideScopedEvaluator

[MEDIUM] Hardcoded sys_ids — 7 scripts contain hardcoded sys_ids
`;

const OPTIONS = {
  title: 'Security Audit Report',
  capability: 'scan-security',
  instanceName: 'prod',
  instanceUrl: 'https://prod.service-now.com',
};

describe('generatePptx', () => {
  const outputPath = join(tmpdir(), `nowaikit-test-${Date.now()}.pptx`);

  afterEach(() => {
    try { if (existsSync(outputPath)) unlinkSync(outputPath); } catch { /* ignore */ }
  });

  it('generates a valid PPTX file', async () => {
    const reportData = parseMarkdown(SAMPLE_MARKDOWN, OPTIONS);
    const result = await generatePptx(reportData, outputPath);

    expect(result.filePath).toBe(outputPath);
    expect(result.sizeBytes).toBeGreaterThan(0);
    expect(existsSync(outputPath)).toBe(true);
  });

  it('PPTX starts with PK zip magic bytes', async () => {
    const reportData = parseMarkdown(SAMPLE_MARKDOWN, OPTIONS);
    await generatePptx(reportData, outputPath);

    const buffer = readFileSync(outputPath);
    const header = buffer.subarray(0, 2).toString('ascii');
    expect(header).toBe('PK');
  });

  it('puts the finding, impact and recommendation text in the slide tables', async () => {
    await generatePptx(parseMarkdown(SAMPLE_MARKDOWN, OPTIONS), outputPath);
    const zip = await JSZip.loadAsync(readFileSync(outputPath));
    const names = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    const slides = await Promise.all(names.map((n) => zip.files[n].async('string')));
    const tables = slides.flatMap((x) => x.match(/<a:tbl>[\s\S]*?<\/a:tbl>/g) ?? []).join('');
    for (const text of ['Missing ACLs', 'Unauthorized data access possible', 'Create record-level ACLs']) expect(tables).toContain(text);
  });

  it('generates reasonable file size', async () => {
    const reportData = parseMarkdown(SAMPLE_MARKDOWN, OPTIONS);
    const result = await generatePptx(reportData, outputPath);

    // A PPTX with charts and tables should be at least a few KB
    expect(result.sizeBytes).toBeGreaterThan(5000);
    // But shouldn't be unreasonably large
    expect(result.sizeBytes).toBeLessThan(2000000);
  });
});

describe('slide layout', () => {
  it('shares items over slides by height and never drops one', async () => {
    const { paginate, textHeight } = await import('../../src/reports/pptx-generator.js');
    expect(paginate([1, 2, 3, 4], () => 2, 4)).toEqual([[1, 2], [3, 4]]);
    expect(paginate([9, 1], (n) => n, 4)).toEqual([[9], [1]]);
    expect(textHeight('x'.repeat(400), 2, 9)).toBeGreaterThan(textHeight('x'.repeat(40), 2, 9) * 5);
  });

  it('puts data tables, text sections and ids on slides, without markdown marks', async () => {
    const markdown = '# H\n\nScore: 62/100\n\n## Executive Summary\n\nTwo **rules** on `incident`, see [the list](https://acme.service-now.com/x.do).\n\n## Jobs\n\n- [HIGH] JOB-01 Overlap\n\n## Data\n\n| Table | Records |\n|---|---|\n| cmdb_ci | 12 |\n\n## Next steps\n\n- Start with servers\n';
    const out = join(tmpdir(), `nowaikit-layout-${Date.now()}.pptx`);
    await generatePptx(parseMarkdown(markdown, OPTIONS), out);
    const zip = await JSZip.loadAsync(readFileSync(out));
    unlinkSync(out);
    const names = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    const all = (await Promise.all(names.map((n) => zip.files[n].async('string')))).flatMap((x) => [...x.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]));
    for (const t of ['JOB-01', 'cmdb_ci', '12', 'Start with servers', 'the list', 'rules', 'Score: 62/100', 'Not stated']) expect(all).toContain(t);
    expect(all.join(' ')).not.toMatch(/\*\*|`|\]\(|\u2014/);
  });
});

describe('the PowerPoint file', () => {
  it('states paragraph settings once and carries no trace of the library', async () => {
    const out = join(tmpdir(), `nowaikit-tidy-${Date.now()}.pptx`);
    await generatePptx(parseMarkdown(SAMPLE_MARKDOWN, OPTIONS), out);
    const zip = await JSZip.loadAsync(readFileSync(out));
    unlinkSync(out);
    for (const name of Object.keys(zip.files)) {
      if (/^ppt\/slides\/slide\d+\.xml$/.test(name)) {
        for (const [p] of (await zip.files[name].async('string')).matchAll(/<a:p>.*?<\/a:p>/gs)) expect(p.match(/<a:pPr/g)?.length ?? 0, name).toBeLessThanOrEqual(1);
      }
      if (name.endsWith('.xlsx')) {
        const sheet = await JSZip.loadAsync(await zip.files[name].async('nodebuffer'));
        expect(await sheet.file('docProps/core.xml')!.async('string')).not.toMatch(/pptxgen/i);
      }
      if (name.endsWith('.xml')) expect(await zip.files[name].async('string'), name).not.toMatch(/pptxgen/i);
    }
  });
});

describe('white-label slides', () => {
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGNk+M/wHwAEBAH/r8h7JgAAAABJRU5ErkJggg==';
  const markdown = '# Health\n\n## Executive summary\n\nOverall health: Degraded\n\nTwo things to fix.\n\n## Jobs\n\n'
    + Array.from({ length: 14 }, (_, i) => `- [HIGH] JOB-0${i + 1} Finding number ${i + 1} - Detail\n  - Impact: Slow\n  - Recommendation: Fix it`).join('\n');

  async function slides(brand?: { company?: string; accentColor?: string; logoBase64?: string }): Promise<{ text: string[]; media: number }> {
    const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { generateReport } = await import('../../src/reports/index.js');
    const JSZip = (await import('jszip')).default;
    const dir = mkdtempSync(join(tmpdir(), 'nk-pptx-'));
    try {
      const res = await generateReport(markdown, 'pptx', { title: 'Health', capability: 'scan-health', instanceName: 'acme', instanceUrl: 'https://acme.service-now.com', outputDir: dir, brand });
      const zip = await JSZip.loadAsync(readFileSync(res.filePath));
      const names = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
      return { text: await Promise.all(names.map((n) => zip.file(n)!.async('string'))), media: Object.keys(zip.files).filter((n) => /^ppt\/media\/.+\.png$/.test(n)).length };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  it('puts the company and its logo on the cover and the last slide', async () => {
    const { text, media } = await slides({ company: 'Acme', accentColor: '#2563EB', logoBase64: PNG });
    expect(text[0]).toContain('Prepared for Acme');
    expect(text[0]).toContain('<p:pic>');
    expect(text.at(-1)).toContain('>Acme<');
    expect(text.at(-1)).toContain('<p:pic>');
    expect(text.at(-1)).not.toContain('The #1 AI App');
    expect(media).toBeGreaterThan(0);
  });

  it('shows every finding, continuing on another slide', async () => {
    const all = (await slides()).text.join('');
    for (let i = 1; i <= 14; i++) expect(all).toContain(`Finding number ${i}`);
    expect(all).toContain(', continued');
  });

  it('keeps every shape inside the slide', async () => {
    const { text } = await slides({ company: 'Acme', logoBase64: PNG });
    for (const xml of text) for (const m of xml.matchAll(/<a:off x="(\d+)" y="(\d+)"\/><a:ext cx="(\d+)" cy="(\d+)"/g)) {
      expect(Number(m[2]) + Number(m[4])).toBeLessThanOrEqual(5143500 + 2000);
      expect(Number(m[1]) + Number(m[3])).toBeLessThanOrEqual(9144000 + 2000);
    }
  });

  it('keeps the NowAIKit look when no branding is given', async () => {
    const { text } = await slides();
    expect(text.at(-1)).toContain('The #1 AI App for ServiceNow');
  });
});
