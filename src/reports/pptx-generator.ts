/**
 * PPTX slide deck generator using pptxgenjs.
 * Produces branded presentation with native charts and tables.
 */
import { existsSync } from 'node:fs';
import type { ReportData, ReportFinding, ReportResult, ReportTable, Severity } from './types.js';
import { BRAND, severityColor, severityLabel, buildRecordLink, linkifyTextPptx as linkifyPptx, plainMarks, reportPalette, reportLinkColor, pngSize } from './brand.js';
import { LOGO_ON_DARK, LOGO_ON_LIGHT } from './logo.js';
import { OFFICE_FONTS, cjkLanguage, isRtl, type CjkLanguage } from './fonts.js';
import { NOT_STATED, columnShares, findingCount, markdownBlocks, reportSections, type ProseBlock } from './blocks.js';

const FONT = 'Arial';
/** The part of a slide below the title and above the footer, in inches. */
const BODY = { x: 0.5, y: 1.0, w: 9, h: 4.2 };
/** The longest text one table cell takes before it is cut. The PDF, Word file and findings register keep all of it. */
const CELL_LIMIT = 700;

/** The height a text needs, from the average letter width of Arial. Errs on the tall side. */
export function textHeight(text: string, widthIn: number, fontSize: number): number {
  const perLine = Math.max(4, Math.floor((widthIn * 72) / (fontSize * 0.53)));
  const lines = shown(text).split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / perLine)), 0);
  return (lines * fontSize * 1.2) / 72;
}

/** The text a reader sees: a Markdown link takes the room of its label, not of its address. */
const shown = (text: string): string => text.replace(/\[([^\]\n]{1,200})\]\(https?:\/\/(?:[^\s()]|\([^\s()]*\))+\)/g, '$1');

/** Cut at a word when a text is longer than the limit. A text that was cut keeps its words and loses its Markdown links. */
function shorten(text: string, limit = CELL_LIMIT): string {
  const seen = shown(text);
  return seen.length <= limit ? text : `${seen.slice(0, limit).replace(/\s+\S*$/, '')} ...`;
}

/** Share items over slides, so that each slide's items fit the height. */
export function paginate<T>(items: T[], heightOf: (item: T) => number, max: number): T[][] {
  const pages: T[][] = [];
  let used = 0;
  for (const item of items) {
    const h = heightOf(item);
    if (!pages.length || used + h > max) { pages.push([]); used = 0; }
    pages.at(-1)!.push(item);
    used += h;
  }
  return pages;
}

const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

/**
 * Finish the file pptxgenjs made. It repeats the paragraph settings before every run, which the format only allows
 * once at the start of a paragraph, names itself as the author of each chart's data sheet, and does not compress.
 * East Asian text gets a font that Office has for that language, and Arabic and Hebrew paragraphs run right to left.
 */
async function tidyPackage(file: Buffer, company: string, language?: CjkLanguage): Promise<Buffer> {
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(file);
  const author = company.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  for (const name of Object.keys(zip.files)) {
    if (/^ppt\/slides\/slide\d+\.xml$/.test(name)) {
      const xml = await zip.file(name)!.async('string');
      let text = xml.replace(/<\/a:r><a:pPr(?:\s[^<>]*)?(?:\/>|>.*?<\/a:pPr>)/gs, '</a:r>');
      if (language) text = text.replace(/<a:ea typeface="[^"]*"/g, `<a:ea typeface="${OFFICE_FONTS[language].face}"`);
      text = text.replace(/<a:p>.*?<\/a:p>/gs, (p) => {
        if (!isRtl([...p.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => m[1]).join(''))) return p;
        return /<a:pPr[\s/>]/.test(p)
          ? p.replace(/<a:pPr((?:\s[^<>/]*)?)/, (_, attrs: string) => `<a:pPr${attrs.replace(/ (?:algn="l"|rtl="\d")/g, '')}${/algn="(?!l")/.test(attrs) ? '' : ' algn="r"'} rtl="1"`)
          : p.replace('<a:p>', '<a:p><a:pPr algn="r" rtl="1"/>');
      });
      zip.file(name, text);
    } else if (/^ppt\/embeddings\/.+\.xlsx$/.test(name)) {
      const sheet = await JSZip.loadAsync(await zip.file(name)!.async('nodebuffer'));
      const core = await sheet.file('docProps/core.xml')?.async('string');
      if (core) sheet.file('docProps/core.xml', core.replace(/PptxGenJS/g, () => author));
      zip.file(name, await sheet.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
    }
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** Generate a branded PPTX from ReportData. Returns file path and size. */
export async function generatePptx(data: ReportData, outputPath: string): Promise<ReportResult> {
  // The build ships the library as one file, see scripts/copy-report-files.mjs. Run from source, it is a dev dependency.
  const shipped = new URL('../vendor/pptxgen.js', import.meta.url);
  const PptxGenJS = ((existsSync(shipped) ? await import(shipped.href) : await import('pptxgenjs')) as typeof import('pptxgenjs')).default;
  const { writeFileSync } = await import('fs');

  // White-label branding (falls back to NowAIKit).
  const accent = data.brand?.accent || BRAND.teal;
  const company = data.brand?.company || 'NowAIKit';

  const whiteLabel = company !== 'NowAIKit';
  const { heading, cover, onCover } = reportPalette(data.brand);
  const headingHex = heading.replace('#', '');
  const linkColor = reportLinkColor(data.brand);
  const linkifyTextPptx = (text: string, url: string, opts?: Record<string, any>) => linkifyPptx(text, url, opts, linkColor);
  // A customer's logo sits on a white tile on dark slides. The NowAIKit wordmark has its own version for them.
  const ownLogo = data.brand?.logoBase64;
  const logo = ownLogo ?? (whiteLabel ? undefined : LOGO_ON_LIGHT);
  const coverLogo = ownLogo ?? (whiteLabel ? undefined : LOGO_ON_DARK);
  /** A logo box that keeps the picture's shape inside a maximum width and height. */
  const logoBox = (maxW: number, maxH: number): { w: number; h: number } => {
    const size = logo ? pngSize(logo) : undefined;
    const ratio = size ? size.width / size.height : 1;
    return ratio > maxW / maxH ? { w: maxW, h: maxW / ratio } : { w: maxH * ratio, h: maxH };
  };

  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_16x9'; // 10 x 5.625 inches
  pptx.author = company;
  pptx.company = company;
  pptx.title = data.title;
  pptx.subject = `${data.capability} report for ${data.instanceName}`;

  // Define master slides
  pptx.defineSlideMaster({
    title: 'BRANDED',
    background: { color: BRAND.white },
    objects: [
      // Top teal bar
      { rect: { x: 0, y: 0, w: '100%', h: 0.06, fill: { color: accent.replace('#', '') } } },
      // Bottom bar with branding
      { rect: { x: 0, y: 5.335, w: '100%', h: 0.29, fill: { color: BRAND.offWhite.replace('#', '') } } },
      {
        text: {
          text: company === 'NowAIKit' ? 'NowAIKit | nowaikit.com' : company,
          options: { x: 0.3, y: 5.355, w: 4, h: 0.25, fontSize: 8, fontFace: FONT, color: BRAND.textLight.replace('#', '') },
        },
      },
      {
        text: {
          text: data.instanceName,
          options: { x: 6.7, y: 5.355, w: 3, h: 0.25, fontSize: 8, fontFace: FONT, color: BRAND.textLight.replace('#', ''), align: 'right' },
        },
      },
      ...(logo ? [{ image: { data: `image/png;base64,${logo}`, x: 9.6 - logoBox(1.4, 0.42).w, y: 0.25, ...logoBox(1.4, 0.42) } }] : []),
    ],
  });

  // ─── Slide 1: Title ────────────────────────────────────────────────────
  const titleSlide = pptx.addSlide();
  titleSlide.background = { color: cover.replace('#', '') };
  titleSlide.addShape('rect', { x: 0, y: 0, w: '100%', h: 0.1, fill: { color: (whiteLabel ? onCover : accent).replace('#', '') } });

  if (coverLogo) {
    const box = logoBox(2.4, 0.72);
    const inset = ownLogo ? 0.14 : 0;
    if (ownLogo) titleSlide.addShape('roundRect', { x: 0.8, y: 0.6, w: box.w + 0.28, h: box.h + 0.28, fill: { color: 'FFFFFF' }, rectRadius: 0.08 });
    titleSlide.addImage({ data: `image/png;base64,${coverLogo}`, x: 0.8 + inset, y: 0.6 + inset, ...box, altText: `${company} logo` });
  }

  titleSlide.addText(data.title, {
    x: 0.8, y: 1.75, w: 8.4, h: 1.0,
    fontSize: 34, bold: true, color: BRAND.white.replace('#', ''),
    fontFace: FONT, margin: 0, fit: 'shrink',
  });

  if (whiteLabel || data.capability) {
    titleSlide.addText(whiteLabel ? `Prepared for ${company}` : `Capability: ${data.capability}`, {
      x: 0.8, y: 2.75, w: 8.4, h: 0.4,
      fontSize: 16, color: onCover.replace('#', ''),
      fontFace: FONT, margin: 0,
    });
  }

  titleSlide.addText([
    { text: `Instance: ${data.instanceName}`, options: { breakLine: true } },
    { text: data.instanceUrl, options: { hyperlink: { url: data.instanceUrl }, color: onCover.replace('#', ''), breakLine: true } },
    { text: `Date: ${data.scanDate}` },
  ], {
    x: 0.8, y: 3.4, w: 8.4, h: 1.1,
    fontSize: 13, color: BRAND.white.replace('#', ''),
    fontFace: FONT, margin: 0,
    lineSpacingMultiple: 1.4,
  });

  titleSlide.addText(`Generated by ${company}`, {
    x: 0.8, y: 4.95, w: 8.4, h: 0.3,
    fontSize: 10, color: onCover.replace('#', ''),
    fontFace: FONT, margin: 0,
  });

  const hex = (c: string): string => c.replace('#', '');
  const text = hex(BRAND.text);
  const textLight = hex(BRAND.textLight);
  const addSlide = (title: string, fontSize = 24) => {
    const slide = pptx.addSlide({ masterName: 'BRANDED' });
    slide.addText(title, { x: 0.5, y: 0.25, w: 7.4, h: 0.6, fontSize, bold: true, color: headingHex, fontFace: FONT, fit: 'shrink' });
    return slide;
  };

  /** Prose as paragraphs that can be shared over slides, each with its runs and height. */
  const proseUnits = (blocks: ProseBlock[], size = 12): Array<{ parts: any[]; h: number }> => {
    const unit = (t: string, bullet?: Record<string, unknown> | true) => ({
      parts: linkifyTextPptx(t, data.instanceUrl, { fontSize: size, color: textLight, fontFace: FONT, breakLine: true })
        .map((part, i) => (i === 0 ? { ...part, options: { ...part.options, ...(bullet ? { bullet } : {}), paraSpaceAfter: 6 } } : part)),
      h: textHeight(t, BODY.w - (bullet ? 0.6 : 0.2), size) * 1.1 + 0.09,
    });
    // A long paragraph is split at the end of a sentence, so it can continue on the next slide.
    const split = (t: string): string[] => paginate(t.length > 600 ? t.split(/(?<=[.!?])\s+/) : [t], (x) => x.length, 450).map((p) => p.join(' '));
    return blocks.flatMap((b) => b.type === 'p'
      ? split(b.text).map((t) => unit(t))
      : b.items.map((t, i) => unit(shorten(t, 900), b.type === 'ol' ? { type: 'number', numberStartAt: (b.start ?? 1) + i } : true)));
  };
  const addProse = (slide: ReturnType<typeof addSlide>, units: Array<{ parts: any[]; h: number }>, y = BODY.y) =>
    slide.addText(units.flatMap((u) => u.parts), { x: BODY.x, y, w: BODY.w, h: BODY.y + BODY.h - y, fontFace: FONT, fontSize: 12, valign: 'top' });

  // ─── Slide 2: Executive Summary ────────────────────────────────────────
  const summarySlide = addSlide('Executive Summary');

  // Health status
  if (data.metrics.overallHealth) {
    const healthColor = data.metrics.overallHealth === 'healthy' ? BRAND.healthy
      : data.metrics.overallHealth === 'degraded' ? BRAND.degraded : BRAND.criticalHealth;
    summarySlide.addText(`Overall Health: ${data.metrics.overallHealth.toUpperCase()}`, {
      x: 0.5, y: 1.0, w: 4, h: 0.4,
      fontSize: 14, bold: true, color: healthColor.replace('#', ''),
      fontFace: FONT,
    });
  }

  if (typeof data.metrics.score === 'number') {
    summarySlide.addText(`Score: ${data.metrics.score}/100`, {
      x: 5.5, y: 1.0, w: 4, h: 0.4,
      fontSize: 14, bold: true, color: hex(linkColor), align: 'right',
      fontFace: FONT,
    });
  }

  // Severity count boxes
  const boxWidth = 1.6;
  const boxGap = 0.25;
  const startX = 0.5;
  const boxY = 1.6;

  SEVERITY_ORDER.forEach((sev, i) => {
    const x = startX + i * (boxWidth + boxGap);
    const color = severityColor(sev).replace('#', '');
    summarySlide.addShape('rect', {
      x, y: boxY, w: boxWidth, h: 1.0,
      fill: { color, transparency: 90 },
      line: { color, width: 1.5 },
      rectRadius: 0.05,
    });
    summarySlide.addText(data.metrics.severityCounts[sev].toString(), {
      x, y: boxY + 0.05, w: boxWidth, h: 0.55,
      fontSize: 28, bold: true, color,
      align: 'center', fontFace: FONT,
    });
    summarySlide.addText(severityLabel(sev), {
      x, y: boxY + 0.55, w: boxWidth, h: 0.35,
      fontSize: 10, color: BRAND.textLight.replace('#', ''),
      align: 'center', fontFace: FONT,
    });
  });

  // Total findings and the score of each area
  const areas = data.metrics.areaScores ?? [];
  const totals = [`Total Findings: ${data.metrics.totalFindings}`, ...(areas.length ? [`Area scores: ${areas.map((a) => `${a.area} ${a.score}/100`).join(', ')}`] : [])];
  const totalsHeight = textHeight(totals.join('\n'), BODY.w - 0.2, 12) + 0.12;
  summarySlide.addText(totals.map((t, i) => ({ text: t, options: { bold: i === 0, breakLine: i < totals.length - 1 } })), {
    x: 0.5, y: 2.75, w: 9, h: totalsHeight,
    fontSize: 12, color: text, valign: 'top',
    fontFace: FONT,
  });

  // Executive summary text. What does not fit here continues on the next slide.
  const summaryUnits = proseUnits(markdownBlocks(data.executiveSummary));
  const summaryY = 2.75 + totalsHeight + 0.05;
  let used = 0;
  let onFirst = summaryUnits.findIndex((u) => (used += u.h) > BODY.y + BODY.h - summaryY);
  if (onFirst < 0) onFirst = summaryUnits.length;
  if (onFirst > 0) addProse(summarySlide, summaryUnits.slice(0, onFirst), summaryY);
  for (const page of paginate(summaryUnits.slice(onFirst), (u) => u.h, BODY.h)) addProse(addSlide('Executive Summary, continued'), page);

  // ─── Slide 3: Severity Pie Chart ───────────────────────────────────────
  if (data.metrics.totalFindings > 0) {
    const chartSlide = addSlide('Severity Distribution');

    const pieLabels = SEVERITY_ORDER.filter(s => data.metrics.severityCounts[s] > 0);
    const pieValues = pieLabels.map(s => data.metrics.severityCounts[s]);
    const pieColors = pieLabels.map(s => severityColor(s).replace('#', ''));

    if (pieValues.length > 0) {
      chartSlide.addChart('pie', [{ name: 'Findings', labels: pieLabels.map(s => severityLabel(s)), values: pieValues }], {
        x: 0.5, y: 1.05, w: 4.5, h: 4.1,
        showTitle: false,
        showValue: true,
        showPercent: true,
        chartColors: pieColors,
        dataLabelFontSize: 11,
        dataLabelFontBold: true,
        dataLabelColor: 'FFFFFF',
        showLegend: true,
        legendPos: 'b',
        legendFontSize: 10,
        legendFontFace: FONT,
        legendColor: text,
        altText: `Findings by severity: ${pieLabels.map((sev, i) => `${severityLabel(sev)} ${pieValues[i]}`).join(', ')}`,
      });
    }

    // Category breakdown as bar chart
    const catEntries = Object.entries(data.metrics.categoryBreakdown)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);

    if (catEntries.length > 0) {
      chartSlide.addChart('bar', [{ name: 'Findings', labels: catEntries.map(e => e[0].slice(0, 20)), values: catEntries.map(e => e[1]) }], {
        x: 5.5, y: 1.05, w: 4.2, h: 4.1,
        showTitle: true,
        title: 'By Category',
        titleFontSize: 12,
        titleColor: headingHex,
        chartColors: [accent.replace('#', '')],
        showValue: true,
        dataLabelFontSize: 9,
        catAxisLabelFontSize: 9,
        catAxisLabelFontFace: FONT,
        valAxisHidden: true,
        valGridLine: { style: 'none' },
        altText: `Findings by category: ${catEntries.map(([name, n]) => `${name} ${n}`).join(', ')}`,
        barDir: 'bar',
      });
    }
  }

  // ─── Slides 4+: Findings, tables and text of each section ──────────────
  const border = { type: 'solid' as const, pt: 0.5, color: hex(BRAND.grayLight) };
  const headerRow = (labels: string[]) => labels.map((label) => ({ text: label, options: { bold: true, fontSize: 10, fontFace: FONT, color: headingHex, fill: { color: hex(BRAND.offWhite) }, valign: 'middle' as const } }));
  const HEADER_H = 0.32;
  const CELL_PAD = 0.14; // the space pptxgenjs leaves above and below the text of a cell
  const findingCols = [1.0, 3.4, 2.5, 2.5];

  /** The lines of a finding's main cell, in order: id, title, description, evidence and effort. */
  const findingLines = (f: ReportFinding): Array<{ text: string; opts: Record<string, any> }> => [
    ...(f.id ? [{ text: f.id, opts: { fontSize: 7, bold: true, color: textLight } }] : []),
    { text: shorten(f.title, 300), opts: { fontSize: 9, bold: true, color: text } },
    ...(f.description && f.description !== f.title ? [{ text: shorten(f.description, 400), opts: { fontSize: 8, color: textLight } }] : []),
    ...(f.evidence ? [{ text: shorten(f.evidence, 400), opts: { fontSize: 7, italic: true, color: textLight } }] : []),
    ...(f.effort ? [{ text: `Effort: ${f.effort}`, opts: { fontSize: 7, color: textLight } }] : []),
  ];
  const findingHeight = (f: ReportFinding): number => CELL_PAD + Math.max(
    findingLines(f).reduce((h, l) => h + textHeight(l.text, findingCols[1]! - 0.2, l.opts.fontSize), f.recordUrl ? 0.12 : 0),
    textHeight(shorten(f.impact || NOT_STATED), findingCols[2]! - 0.2, 9),
    textHeight(shorten(f.recommendation || NOT_STATED), findingCols[3]! - 0.2, 9),
  );
  const findingRow = (f: ReportFinding): any[] => {
    const lines = findingLines(f);
    const parts = lines.flatMap((l, i) => linkifyTextPptx(l.text, data.instanceUrl, { ...l.opts, fontFace: FONT, breakLine: i < lines.length - 1 || !!f.recordUrl }));
    if (f.table && f.sysId) parts.push({ text: 'View in ServiceNow', options: { fontSize: 7, fontFace: FONT, color: hex(linkColor), underline: { style: 'sng' }, hyperlink: { url: buildRecordLink(data.instanceUrl, f.table, f.sysId) } } });
    return [
      { text: severityLabel(f.severity), options: { fontSize: 9, bold: true, fontFace: FONT, color: hex(severityColor(f.severity)) } },
      { text: parts },
      { text: linkifyTextPptx(shorten(f.impact || NOT_STATED), data.instanceUrl, { fontSize: 9, fontFace: FONT, color: textLight }) },
      { text: linkifyTextPptx(shorten(f.recommendation || NOT_STATED), data.instanceUrl, { fontSize: 9, fontFace: FONT, color: text }) },
    ];
  };

  type Room = { slide: ReturnType<typeof addSlide>; y: number };

  /** Draws a table and returns the room that is left under it. */
  const addDataTable = (title: string, table: ReportTable, firstSlide?: Room): Room | undefined => {
    let left: Room | undefined;
    const widths = columnShares(table, 115).map((share) => 9.4 * share);
    const headers = table.headers.map((h) => plainMarks(h.replace(/\*\*/g, '')));
    const headerHeight = Math.max(HEADER_H, CELL_PAD + Math.max(...headers.map((h, i) => textHeight(h, widths[i]! - 0.2, 10))));
    const heightOf = (row: string[]) => CELL_PAD + Math.max(...row.map((c, i) => textHeight(shorten(c, 300), widths[i]! - 0.2, 9)));
    const pages = paginate(table.rows, heightOf, BODY.h - headerHeight - (firstSlide ? firstSlide.y - BODY.y : 0));
    pages.forEach((rows, i) => {
      const target = i === 0 && firstSlide ? firstSlide : { slide: addSlide(i || firstSlide ? `${title.replace(/, continued$/, '')}, continued` : title, 20), y: BODY.y };
      target.slide.addTable([
        headerRow(headers),
        ...rows.map((row) => row.map((c) => ({ text: linkifyTextPptx(shorten(c, 300), data.instanceUrl, { fontSize: 9, fontFace: FONT, color: text }) }))),
      ], { x: 0.3, y: target.y, w: 9.4, colW: widths, rowH: [headerHeight, ...rows.map(heightOf)], border, fontFace: FONT, autoPage: false });
      left = { slide: target.slide, y: target.y + headerHeight + rows.reduce((h, row) => h + heightOf(row), 0) + 0.15 };
    });
    return left;
  };

  for (const { section, prose, flow } of reportSections(data)) {
    const count = section.findings.length;
    paginate(section.findings, findingHeight, BODY.h - HEADER_H).forEach((page, i) => {
      const slide = addSlide(`${section.title} (${findingCount(count)})${i ? ', continued' : ''}`, 20);
      slide.addTable([headerRow(['Severity', 'Finding', 'Impact', 'Recommendation']), ...page.map(findingRow)], {
        x: 0.3, y: BODY.y, w: 9.4, colW: findingCols, rowH: [HEADER_H, ...page.map(findingHeight)], border, fontFace: FONT, autoPage: false,
      });
      // The section's introduction goes to the speaker notes, so the slide stays a table.
      if (i === 0 && prose.length) slide.addNotes(prose.flatMap((b) => b.type === 'p' ? [b.text] : b.items).map((t) => plainMarks(t.replace(/\*\*/g, ''))).join('\n'));
    });

    let continued = count > 0;
    // What comes next goes on the same slide when there is room for it.
    let room: Room | undefined;
    const title = () => `${section.title}${continued ? ', continued' : ''}`;
    let units: ReturnType<typeof proseUnits> = [];
    const heightOf = (list: typeof units) => list.reduce((h, u) => h + u.h, 0);
    const flush = () => {
      if (!units.length) return;
      if (room && room.y + heightOf(units) <= BODY.y + BODY.h) {
        addProse(room.slide, units, room.y);
        room = { slide: room.slide, y: room.y + heightOf(units) + 0.1 };
      } else {
        for (const page of paginate(units, (u) => u.h, BODY.h)) {
          const slide = addSlide(title(), 20);
          addProse(slide, page);
          room = { slide, y: BODY.y + heightOf(page) + 0.1 };
          continued = true;
        }
      }
      units = [];
    };
    // Where findings have the slides, the text is in the notes and only the tables follow.
    for (const block of flow) {
      if (block.type === 'findings') continue;
      if (block.type !== 'table') {
        if (!count) units.push(...proseUnits([block]));
        continue;
      }
      flush();
      const under = room && room.y < BODY.y + BODY.h / 2 ? room : undefined;
      room = addDataTable(under ? section.title : title(), block.table, under);
      continued = true;
    }
    flush();
  }

  // ─── Priority Recommendations ──────────────────────────────────────────
  const priorities = data.findings.filter((f) => (f.severity === 'critical' || f.severity === 'high') && f.recommendation).slice(0, 8);
  const priorityUnits = priorities.map((f, i) => {
    const title = `${i + 1}. [${severityLabel(f.severity)}] ${shorten(f.title, 200)}`;
    const advice = shorten(f.recommendation!, 400);
    return {
      parts: [
        ...linkifyTextPptx(title, data.instanceUrl, { fontSize: 11, bold: true, color: text, fontFace: FONT, breakLine: true }),
        ...linkifyTextPptx(advice, data.instanceUrl, { fontSize: 10, color: textLight, fontFace: FONT, breakLine: true }).map((p, k) => (k === 0 ? { ...p, options: { ...p.options, paraSpaceAfter: 8 } } : p)),
      ],
      h: textHeight(title, BODY.w - 0.2, 11) + textHeight(advice, BODY.w - 0.2, 10) + 0.12,
    };
  });
  paginate(priorityUnits, (u) => u.h, BODY.h).forEach((page, i) => addProse(addSlide(`Priority Recommendations${i ? ', continued' : ''}`), page));

  // ─── Closing Slide ─────────────────────────────────────────────────────
  const closingSlide = pptx.addSlide();
  closingSlide.background = { color: cover.replace('#', '') };
  closingSlide.addShape('rect', { x: 0, y: 5.525, w: '100%', h: 0.1, fill: { color: (whiteLabel ? onCover : accent).replace('#', '') } });

  if (coverLogo) {
    const box = logoBox(2.8, 0.9);
    if (ownLogo) closingSlide.addShape('roundRect', { x: 5 - box.w / 2 - 0.16, y: 0.95, w: box.w + 0.32, h: box.h + 0.32, fill: { color: 'FFFFFF' }, rectRadius: 0.08 });
    closingSlide.addImage({ data: `image/png;base64,${coverLogo}`, x: 5 - box.w / 2, y: 1.11, ...box, altText: `${company} logo` });
  }

  // The NowAIKit wordmark already says the name.
  if (whiteLabel || ownLogo) {
    closingSlide.addText(company, {
      x: 0, y: 2.3, w: '100%', h: 0.9,
      fontSize: 36, bold: true, color: BRAND.white.replace('#', ''),
      align: 'center', fontFace: FONT,
    });
  }

  closingSlide.addText(whiteLabel ? data.brand?.footer || data.title : 'The #1 AI App for ServiceNow', {
    x: 0, y: whiteLabel || ownLogo ? 3.15 : 2.5, w: '100%', h: 0.5,
    fontSize: 16, color: onCover.replace('#', ''),
    align: 'center', fontFace: FONT,
  });

  closingSlide.addText([
    { text: whiteLabel ? 'Powered by NowAIKit' : 'nowaikit.com', options: { hyperlink: { url: 'https://nowaikit.com' }, color: onCover.replace('#', '') } },
  ], {
    x: 0, y: 4.6, w: '100%', h: 0.4,
    fontSize: whiteLabel ? 10 : 14, align: 'center', fontFace: FONT,
  });

  // ─── Write file ────────────────────────────────────────────────────────
  const file = await tidyPackage(await pptx.write({ outputType: 'nodebuffer' }) as Buffer, company, cjkLanguage(`${data.title}\n${data.rawMarkdown}`));
  writeFileSync(outputPath, file);
  return { filePath: outputPath, sizeBytes: file.length };
}
