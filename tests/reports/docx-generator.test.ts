import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { generateReport } from '../../src/reports/index.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGNk+M/wHwAEBAH/r8h7JgAAAABJRU5ErkJggg==';
const SYS_ID = 'a'.repeat(32);
const MARKDOWN = `# Health

Score: 62/100

## Executive Summary

Overall health: Degraded. The \`incident\` rules need **work** & care.

- Area score: Automation 48/100

## Automation <rules>

- [CRITICAL] AUT-01 Rule calls current.update()\u0007
  - Evidence: https://acme.service-now.com/sys_script.do?sys_id=${SYS_ID}
  - Impact: Saves are slow
  - Recommendation: Use a before rule
  - Effort: S
- [INFO] AUT-02 Plugin not used

## Data quality

1. Servers first
2. Then applications

| Table | Records |
|---|---|
| cmdb_ci_server | 1204 |

1. A second list
`;

const dir = mkdtempSync(join(tmpdir(), 'nk-docx-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function parts(brand?: { company?: string; accentColor?: string; logoBase64?: string; footer?: string }) {
  const res = await generateReport(MARKDOWN, 'docx', { title: 'Health & safety', capability: 'scan-health', instanceName: 'acme', instanceUrl: 'https://acme.service-now.com', outputDir: dir, brand });
  const zip = await JSZip.loadAsync(readFileSync(res.filePath));
  const read = (name: string) => zip.file(name)!.async('string');
  return { res, zip, doc: await read('word/document.xml'), rels: await read('word/_rels/document.xml.rels'), core: await read('docProps/core.xml'), footer: await read('word/footer1.xml'), numbering: await read('word/numbering.xml') };
}
const words = (xml: string) => [...xml.matchAll(/<w:t [^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join('|');

/** The first problem in an XML text (a tag that is not closed, a bare & or a character XML forbids), or null. */
function xmlProblem(xml: string): string | null {
  const open: string[] = [];
  const body = xml.replace(/^<\?xml[^>]*\?>\s*/, '');
  if (/&(?!(?:amp|lt|gt|quot|apos);)/.test(body)) return 'bare &';
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(body)) return 'control character';
  for (const [tag, close, name, self] of body.matchAll(/<(\/?)([\w:]+)(?:\s+[\w:]+="[^"<]*")*\s*(\/?)>|<[^>]*>/g)) {
    if (!name) return `bad tag ${tag}`;
    if (close) { if (open.pop() !== name) return `unexpected ${tag}`; } else if (!self) open.push(name);
  }
  return open.length ? `not closed: ${open.join(' ')}` : null;
}

describe('Word reports', () => {
  it('writes valid parts, and every link and picture has a target', async () => {
    const { res, zip, doc, rels } = await parts();
    expect(res.filePath).toMatch(/\.docx$/);
    for (const name of Object.keys(zip.files).filter((n) => /\.(xml|rels)$/.test(n))) {
      expect(xmlProblem(await zip.file(name)!.async('string')), name).toBeNull();
    }
    for (const [, id] of doc.matchAll(/r:(?:id|embed)="([^"]+)"/g)) expect(rels).toContain(`Id="${id}"`);
  });

  it('holds the findings, scores, tables and record links', async () => {
    const { doc, rels } = await parts();
    const text = words(doc);
    for (const t of ['Health &amp; safety', '62/100', 'Automation', '48/100', 'AUT-01', 'Rule calls current.update()', 'Saves are slow', 'Use a before rule', 'Effort: S', 'cmdb_ci_server', '1204', 'Not stated', 'Automation &lt;rules&gt;']) expect(text).toContain(t);
    expect(rels).toContain(`sys_script.do?sys_id=${SYS_ID}`);
    expect(text).not.toMatch(/\*\*|`|\u0007|\u2014/);
    // The area score has its own table, so its line is not repeated in the summary.
    expect(text).not.toContain('Area score:');
  });

  it('starts every numbered list at 1 and repeats table headings', async () => {
    const { doc, numbering } = await parts();
    expect(numbering.match(/<w:startOverride w:val="1"\/>/g)).toHaveLength(2);
    expect(doc).toContain('<w:tblHeader/>');
    expect(doc).toContain('<w:pStyle w:val="Heading1"/>');
  });

  it('carries only the customer brand when one is given', async () => {
    const { zip, doc, core, footer } = await parts({ company: 'Acme', accentColor: '#C2410C', logoBase64: PNG, footer: 'Acme, confidential' });
    expect(core).toContain('<dc:creator>Acme</dc:creator>');
    expect(words(footer)).toContain('Acme, confidential');
    expect(doc).toContain('descr="Acme logo"');
    expect((await zip.file('word/media/logo.png')!.async('base64'))).toBe(PNG);
    expect(doc + core + footer).not.toMatch(/nowaikit/i);
  });

  it('has no logo when a company brings none, and the NowAIKit one by default', async () => {
    expect((await parts({ company: 'Acme' })).zip.file('word/media/logo.png')).toBeNull();
    expect((await parts()).zip.file('word/media/logo.png')).not.toBeNull();
  });

  it('writes the findings register next to it', async () => {
    const { res } = await parts();
    expect(existsSync(res.registerPaths!.csv)).toBe(true);
    expect(res.registerPaths!.csv).toMatch(/\.findings\.csv$/);
    expect(res.registerPaths!.csv).not.toContain('.docx');
  });
});
