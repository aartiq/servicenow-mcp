import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { applyFonts, cjkLanguage, fontRuns, isRtl, orderLine } from '../../src/reports/fonts.js';
import { generateReport } from '../../src/reports/index.js';

const fonts = (text: string, language?: any) => fontRuns(text, language).map((r) => r.font);
const shown = (text: string) => fontRuns(text).map((r) => r.text).join('');

describe('fonts for every language', () => {
  it('has a font for each script', () => {
    const samples: Record<string, string> = { jp: '日本語かな', sc: '简体中文', tc: '繁體中文變更', kr: '한국어', thai: 'สวัสดี', hebrew: 'שלום', arabic: 'مرحبا', devanagari: 'नमस्ते' };
    for (const [font, text] of Object.entries(samples)) expect(fonts(text, cjkLanguage(text)), text).toEqual([font]);
    for (const text of ['plain text', 'Čeština', 'Türkçe', 'Tiếng Việt', 'Ελληνικά', 'Русский']) expect(fonts(text), text).toEqual(['Roboto']);
  });

  it('tells Japanese, Korean and both ways to write Chinese apart', () => {
    expect(cjkLanguage('設定を変更する')).toBe('jp');
    expect(cjkLanguage('설정 변경')).toBe('kr');
    expect(cjkLanguage('请在测试环境中验证变更')).toBe('sc');
    expect(cjkLanguage('請在測試環境中驗證變更')).toBe('tc');
    expect(cjkLanguage('English only')).toBeUndefined();
  });

  it('never leaves an empty box for the signs AI reports use', () => {
    expect(shown('✅ Done → next ❌ failed ⚠️ soon 🔴 high')).toBe('✔ Done → next ✘ failed ⚠ soon ● high');
    expect(shown('Fast 🚀 fix')).toBe('Fast fix');
    expect(shown('🚀 Fast fix')).toBe('Fast fix');
  });

  it('keeps links and styles when a text needs two fonts', () => {
    const node = applyFonts({ text: [{ text: '障害 INC1', link: 'https://x', bold: true }], style: 'body' }, 'jp');
    expect(node).toEqual({ style: 'body', text: [{ text: '障害', font: 'jp', link: 'https://x', bold: true }, { text: ' INC1', link: 'https://x', bold: true }] });
    const plain = { text: ['a', { text: 'b', bold: true }] };
    expect(applyFonts(plain)).toEqual(plain);
  });
});

describe('text that reads from right to left', () => {
  const line = (...words: string[]) => {
    const inlines = words.map((text, i) => ({ text, x: 0, width: text.length * 10, trailingCut: / $/.test(text) && i === words.length - 1 ? 10 : / $/.test(text) ? 10 : 0 }));
    const l = { inlines, getWidth: () => inlines.reduce((s, i) => s + i.width, 0) - inlines[inlines.length - 1]!.trailingCut };
    orderLine(l);
    return [...inlines].sort((a, b) => a.x - b.x).map((i) => i.text.trim());
  };

  it('puts the words in reading order and keeps an English name whole', () => {
    expect(line('אחת ', 'שתיים ', 'שלוש')).toEqual(['שלוש', 'שתיים', 'אחת']);
    expect(line('בטבלת ', 'open ', 'incident ', 'יש')).toEqual(['יש', 'open', 'incident', 'בטבלת']);
    expect(line('כפולות ', '(CMDB) ', 'כאן')).toEqual(['כאן', '(CMDB)', 'כפולות']);
  });

  it('leaves other lines alone and does not order a line twice', () => {
    expect(line('one ', 'two')).toEqual(['one', 'two']);
    expect(isRtl('123 שלום')).toBe(true);
    expect(isRtl('incident שלום')).toBe(false);
  });
});

describe('reports in other languages', () => {
  const md = '# レポート\n\n## Summary\n設定を変更する前に確認してください。\n\n## العربية\nمرحبا بالعالم\n';
  const options = (outputDir: string) => ({ outputDir, title: 'レポート', instanceName: 'dev', instanceUrl: 'https://x.service-now.com', capability: 'scan-health' });

  it('embeds the fonts in the PDF and prints no warning', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nak-fonts-'));
    const seen = [vi.spyOn(console, 'warn'), vi.spyOn(console, 'error'), vi.spyOn(process, 'emitWarning')];
    try {
      const pdf = readFileSync((await generateReport(md, 'pdf', options(dir))).filePath, 'latin1');
      expect(pdf).toContain('NotoSansJP');
      expect(pdf).toContain('NotoSansArabic');
      for (const spy of seen) expect(spy).not.toHaveBeenCalled();
    } finally { seen.forEach((s) => s.mockRestore()); rmSync(dir, { recursive: true, force: true }); }
  });

  it('names the right Office font and marks right-to-left paragraphs in Word and PowerPoint', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nak-fonts-'));
    const open = async (f: 'docx' | 'pptx') => JSZip.loadAsync(readFileSync((await generateReport(md, f, options(dir))).filePath));
    try {
      const word = await open('docx');
      expect(await word.file('word/styles.xml')!.async('string')).toContain('w:eastAsia="Yu Gothic"');
      expect(await word.file('word/document.xml')!.async('string')).toMatch(/<w:bidi\/>.*<w:rtl\/>/s);
      const deck = await open('pptx');
      const slides = (await Promise.all(Object.keys(deck.files).filter((n) => /slides\/slide\d+\.xml$/.test(n)).map((n) => deck.file(n)!.async('string')))).join('');
      expect(slides).toContain('<a:ea typeface="Yu Gothic"');
      expect(slides).toContain('rtl="1"');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
