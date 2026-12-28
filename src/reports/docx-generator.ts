/**
 * Word report generator. Writes the document parts itself and zips them with jszip,
 * which pptxgenjs already brings, so a Word report adds nothing to the install.
 *
 * Headings, lists, tables and links are real Word ones, so the reader can edit the report,
 * use the navigation pane and copy a table into another document.
 */
import JSZip from 'jszip';
import type { ReportData, ReportFinding, ReportResult, Severity } from './types.js';
import { BRAND, pngSize, reportLinkColor, reportPalette, severityColor, severityLabel, textRuns } from './brand.js';
import { LOGO_ON_LIGHT } from './logo.js';
import { OFFICE_FONTS, RTL, cjkLanguage, isRtl } from './fonts.js';
import { NOT_STATED, columnShares, findingCount, markdownBlocks, reportSections, type ProseBlock } from './blocks.js';

const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];
/** A4 with 2 cm margins, in twentieths of a point. */
const PAGE = { width: 11906, height: 16838, margin: 1134 };
const TEXT_WIDTH = PAGE.width - 2 * PAGE.margin;
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const esc = (s: string): string => s
  // Characters XML 1.0 does not allow would make Word refuse the file.
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hex = (c: string): string => c.replace('#', '').toUpperCase();

interface RunStyle { size?: number; color?: string; bold?: boolean; italic?: boolean; shade?: string }

/** Generate a branded Word document from ReportData. Returns file path and size. */
export async function generateDocx(data: ReportData, outputPath: string): Promise<ReportResult> {
  const { writeFileSync } = await import('fs');
  const company = data.brand?.company || 'NowAIKit';
  const ownBrand = company === 'NowAIKit';
  const accent = hex(data.brand?.accent || BRAND.teal);
  const heading = hex(reportPalette(data.brand).heading);
  const linkColor = hex(reportLinkColor(data.brand));
  const logo = data.brand?.logoBase64 ?? (ownBrand ? LOGO_ON_LIGHT : undefined);
  const language = cjkLanguage(`${data.title}\n${data.rawMarkdown}`);
  const eastAsian = language ? OFFICE_FONTS[language] : undefined;
  const logoSize = logo ? pngSize(logo) : undefined;

  // ─── Building blocks ───────────────────────────────────────────────────
  const links: string[] = [];
  const linkId = (url: string): string => {
    if (!links.includes(url)) links.push(url);
    return `link${links.indexOf(url) + 1}`;
  };
  const run = (text: string, s: RunStyle = {}, link = false): string => {
    const props = [
      link ? '<w:rStyle w:val="Hyperlink"/>' : '',
      s.bold ? `<w:b/>${RTL.test(text) ? '<w:bCs/>' : ''}` : '',
      s.italic ? '<w:i/>' : '',
      s.color && !link ? `<w:color w:val="${hex(s.color)}"/>` : '',
      s.size ? `<w:sz w:val="${s.size * 2}"/><w:szCs w:val="${s.size * 2}"/>` : '',
      s.shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${hex(s.shade)}"/>` : '',
      RTL.test(text) ? '<w:rtl/>' : '',
    ].join('');
    return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
  };
  const linked = (text: string, url: string, s: RunStyle = {}): string => `<w:hyperlink r:id="${linkId(url)}" w:history="1">${run(text, s, true)}</w:hyperlink>`;
  /** Report text with bold words and clickable records. */
  const rich = (text: string, s: RunStyle = {}): string => textRuns(text, data.instanceUrl).map((r) => {
    const style = r.bold ? { ...s, bold: true } : s;
    return r.link ? linked(r.text, r.link, style) : run(r.text, style);
  }).join('');
  const para = (runs: string, more = ''): string => {
    // A paragraph that starts in Arabic or Hebrew runs right to left. The setting has a fixed place in the list.
    const rtl = isRtl([...runs.matchAll(/<w:t [^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(''));
    const at = rtl ? more.search(/<w:(?:spacing|ind|jc|outlineLvl)\b/) : -1;
    const props = !rtl ? more : at < 0 ? `${more}<w:bidi/>` : `${more.slice(0, at)}<w:bidi/>${more.slice(at)}`;
    return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${runs}</w:p>`;
  };
  const styled = (style: string, runs: string, more = ''): string => para(runs, `<w:pStyle w:val="${style}"/>${more}`);

  const listStarts: number[] = [];
  const prose = (blocks: ProseBlock[]): string => blocks.map((b) => {
    if (b.type === 'p') return para(rich(b.text));
    // Every numbered list gets its own number, so it starts where it was written to start.
    const num = b.type === 'ul' ? 1 : 1 + listStarts.push(b.start ?? 1);
    return b.items.map((item) => styled('ListParagraph', rich(item), `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${num}"/></w:numPr>`)).join('');
  }).join('');

  const cell = (width: number, content: string, opts: { fill?: string; span?: number } = {}): string =>
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${opts.span ? `<w:gridSpan w:val="${opts.span}"/>` : ''}${opts.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${hex(opts.fill)}"/>` : ''}</w:tcPr>${content}</w:tc>`;
  const row = (cells: string, header = false): string => `<w:tr><w:trPr><w:cantSplit/>${header ? '<w:tblHeader/>' : ''}</w:trPr>${cells}</w:tr>`;
  const table = (widths: number[], rows: string, bars = false): string => {
    const line = (side: string) => `<w:${side} w:val="single" w:sz="${bars ? 24 : 4}" w:space="0" w:color="${bars ? 'FFFFFF' : hex(BRAND.grayLight)}"/>`;
    return `<w:tbl><w:tblPr><w:tblW w:w="${widths.reduce((a, b) => a + b, 0)}" w:type="dxa"/><w:tblBorders>${(bars ? ['insideH'] : ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']).map(line).join('')}</w:tblBorders><w:tblLayout w:type="fixed"/>`
      + '<w:tblCellMar><w:top w:w="70" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="70" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>'
      + `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${rows}</w:tbl>${styled('TableEnd', '')}`;
  };
  const headerRow = (labels: string[], widths: number[]): string => row(labels.map((l, i) => cell(widths[i]!, styled('TableText', rich(l, { bold: true, color: heading }), '<w:keepNext/>'), { fill: BRAND.offWhite })).join(''), true);
  const line = (text: string, s: RunStyle = {}): string => styled('TableText', rich(text, s));
  const split = (parts: number[]): number[] => {
    const total = parts.reduce((a, b) => a + b, 0);
    const widths = parts.map((p) => Math.floor((p / total) * TEXT_WIDTH));
    widths[widths.length - 1]! += TEXT_WIDTH - widths.reduce((a, b) => a + b, 0);
    return widths;
  };

  const body: string[] = [];

  // ─── Cover ─────────────────────────────────────────────────────────────
  if (logo && logoSize) {
    const scale = Math.min(180 / logoSize.width, 60 / logoSize.height);
    const [cx, cy] = [logoSize.width, logoSize.height].map((v) => Math.max(1, Math.round(v * scale * 12700)));
    const alt = esc(`${company} logo`);
    body.push(para(`<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="1" name="Logo" descr="${alt}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="1" name="Logo" descr="${alt}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="logo"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`, '<w:spacing w:before="800" w:after="360"/>'));
  }
  body.push(
    styled('Title', run(data.title), logo && logoSize ? '' : '<w:spacing w:before="1800" w:after="160"/>'),
    ...(data.capability ? [styled('Subtitle', run(`Capability: ${data.capability}`))] : []),
    para(linked(data.instanceUrl, data.instanceUrl, { size: 12 })),
    para(run(`Instance: ${data.instanceName}`, { size: 12, color: BRAND.textLight })),
    para(run(`Report date: ${data.scanDate}`, { size: 12, color: BRAND.textLight }), '<w:spacing w:after="600"/>'),
    para(run(`Generated by ${company}`, { size: 10, color: BRAND.textLight })),
    ownBrand ? para(linked('nowaikit.com', 'https://nowaikit.com', { size: 10 })) : para(run(data.brand?.footer || 'Powered by NowAIKit', { size: 10, color: BRAND.textLight })),
  );

  // ─── Executive summary ─────────────────────────────────────────────────
  const { metrics } = data;
  body.push(styled('Heading1', run('Executive Summary'), '<w:pageBreakBefore/>'));
  if (metrics.overallHealth) {
    const color = metrics.overallHealth === 'healthy' ? BRAND.healthy : metrics.overallHealth === 'degraded' ? BRAND.degraded : BRAND.criticalHealth;
    // Dark text on the amber and green badges, white on the red one.
    const on = metrics.overallHealth === 'critical' ? BRAND.white : BRAND.ink;
    body.push(para(run('Overall health: ', { bold: true }) + run(` ${metrics.overallHealth.toUpperCase()} `, { bold: true, color: on, shade: color })));
  }
  if (typeof metrics.score === 'number') body.push(para(run('Score: ', { bold: true }) + run(`${metrics.score}/100`, { bold: true, size: 14, color: linkColor })));
  const fifth = split([1, 1, 1, 1, 1]);
  body.push(table(fifth, row(SEVERITY_ORDER.map((sev, i) => cell(fifth[i]!,
    styled('TableText', run(String(metrics.severityCounts[sev]), { bold: true, size: 20, color: severityColor(sev) }), '<w:jc w:val="center"/>')
    + styled('TableText', run(severityLabel(sev), { color: BRAND.textLight }), '<w:jc w:val="center"/>'))).join(''))));
  body.push(para(run(`Total findings: ${metrics.totalFindings}`)));
  body.push(prose(markdownBlocks(data.executiveSummary)));
  if (metrics.areaScores?.length) {
    const widths = split([5, 1]);
    body.push(table(widths, headerRow(['Area', 'Score'], widths) + metrics.areaScores.map((a) => row(cell(widths[0]!, line(a.area)) + cell(widths[1]!, line(`${a.score}/100`, { bold: true })))).join('')));
  }

  // ─── Findings by category, as bars made of shaded cells ────────────────
  const categories = Object.entries(metrics.categoryBreakdown).sort((a, b) => b[1] - a[1]).slice(0, 10);
  if (categories.length > 1) {
    const STEPS = 20;
    const widths = split([7, ...Array<number>(STEPS).fill(0.6), 1.5]);
    const span = (from: number, to: number) => widths.slice(from, to).reduce((a, b) => a + b, 0);
    const max = categories[0]![1];
    body.push(styled('Heading2', run('Findings by category')));
    body.push(table(widths, categories.map(([name, n]) => {
      const steps = Math.max(1, Math.round((n / max) * STEPS));
      return row(cell(widths[0]!, line(name))
        + cell(span(1, 1 + steps), styled('TableText', ''), { fill: accent, span: steps })
        + (steps < STEPS ? cell(span(1 + steps, 1 + STEPS), styled('TableText', ''), { span: STEPS - steps }) : '')
        + cell(widths[STEPS + 1]!, line(String(n), { bold: true })));
    }).join(''), true));
  }

  // ─── Sections ──────────────────────────────────────────────────────────
  const findingWidths = split([1.15, 3.3, 2.4, 2.4]);
  const findingRow = (f: ReportFinding): string => row([
    line(severityLabel(f.severity), { bold: true, color: severityColor(f.severity), size: 8 }),
    (f.id ? line(f.id, { bold: true, size: 7, color: BRAND.textLight }) : '')
      + line(f.title, { bold: true })
      + (f.description && f.description !== f.title ? line(f.description, { size: 8, color: BRAND.textLight }) : '')
      + (f.evidence ? line(f.evidence, { size: 8, italic: true, color: BRAND.textLight }) : '')
      + (f.recordUrl ? styled('TableText', linked('View in ServiceNow', f.recordUrl, { size: 8 })) : ''),
    line(f.impact || NOT_STATED, { color: BRAND.textLight }),
    line(f.recommendation || NOT_STATED) + (f.effort ? line(`Effort: ${f.effort}`, { size: 8, color: BRAND.textLight }) : ''),
  ].map((content, i) => cell(findingWidths[i]!, content)).join(''));

  reportSections(data).forEach(({ section, flow }) => {
    const count = section.findings.length;
    body.push(styled('Heading1', rich(section.title) + (count ? run(`  (${findingCount(count)})`, { size: 11, color: BRAND.textLight }) : '')));
    for (const block of flow) {
      if (block.type === 'findings') body.push(table(findingWidths, headerRow(['Severity', 'Finding', 'Impact', 'Recommendation'], findingWidths) + section.findings.map(findingRow).join('')));
      else if (block.type !== 'table') body.push(prose([block]));
      else {
        const t = block.table;
        const widths = split(columnShares(t, 100));
        body.push(table(widths, headerRow(t.headers, widths) + t.rows.map((r) => row(r.map((c, i) => cell(widths[i]!, line(c))).join(''))).join('')));
      }
    }
  });

  // ─── Document parts ────────────────────────────────────────────────────
  const footerText = data.brand?.footer || (ownBrand ? 'NowAIKit | nowaikit.com' : company);
  const field = (name: string): string => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${name} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('1')}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  const footer = styled('Footer', `${run(footerText)}<w:r><w:tab/></w:r>${run(data.instanceName)}<w:r><w:tab/></w:r>${run('Page ')}${field('PAGE')}${run(' of ')}${field('NUMPAGES')}`);

  const style = (id: string, name: string, pPr: string, rPr: string, next = 'Normal'): string =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="${next}"/><w:qFormat/><w:pPr>${pPr}</w:pPr><w:rPr>${rPr}</w:rPr></w:style>`;
  const size = (pt: number): string => `<w:sz w:val="${pt * 2}"/><w:szCs w:val="${pt * 2}"/>`;
  const styles = `<w:styles ${W_NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="${eastAsian?.face ?? 'Arial'}" w:cs="Arial"/><w:color w:val="${hex(BRAND.text)}"/>${size(10.5)}<w:lang w:val="en-US"${eastAsian ? ` w:eastAsia="${eastAsian.lang}"` : ''}/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
    + style('Title', 'Title', `<w:pBdr><w:top w:val="single" w:sz="24" w:space="18" w:color="${accent}"/></w:pBdr><w:spacing w:before="0" w:after="160" w:line="240" w:lineRule="auto"/>`, `<w:b/><w:color w:val="${heading}"/>${size(28)}`)
    + style('Subtitle', 'Subtitle', '<w:spacing w:after="160"/>', `<w:color w:val="${linkColor}"/>${size(15)}`)
    + style('Heading1', 'heading 1', '<w:keepNext/><w:keepLines/><w:spacing w:before="320" w:after="140"/><w:outlineLvl w:val="0"/>', `<w:b/><w:color w:val="${heading}"/>${size(18)}`)
    + style('Heading2', 'heading 2', '<w:keepNext/><w:keepLines/><w:spacing w:before="200" w:after="100"/><w:outlineLvl w:val="1"/>', `<w:b/><w:color w:val="${heading}"/>${size(13)}`)
    + style('ListParagraph', 'List Paragraph', '<w:spacing w:after="60"/><w:ind w:left="500"/>', '', 'ListParagraph')
    + style('TableText', 'Table Text', '<w:spacing w:after="20" w:line="240" w:lineRule="auto"/>', size(9), 'TableText')
    + style('TableEnd', 'Table End', '<w:spacing w:after="0" w:line="160" w:lineRule="exact"/>', size(6))
    + style('Footer', 'footer', `<w:tabs><w:tab w:val="center" w:pos="${Math.round(TEXT_WIDTH / 2)}"/><w:tab w:val="right" w:pos="${TEXT_WIDTH}"/></w:tabs><w:spacing w:after="0"/>`, `<w:color w:val="${hex(BRAND.textLight)}"/>${size(8)}`, 'Footer')
    + `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="${linkColor}"/><w:u w:val="single"/></w:rPr></w:style></w:styles>`;

  const level = (format: string, text: string): string => `<w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="500" w:hanging="300"/></w:pPr></w:lvl>`;
  const numbering = `<w:numbering ${W_NS}><w:abstractNum w:abstractNumId="0">${level('bullet', '\u2022')}</w:abstractNum><w:abstractNum w:abstractNumId="1">${level('decimal', '%1.')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`
    + listStarts.map((start, i) => `<w:num w:numId="${i + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`).join('') + '</w:numbering>';

  // No footer on the cover: the first page has its own, empty one.
  const section = `<w:sectPr><w:footerReference w:type="default" r:id="footer"/><w:pgSz w:w="${PAGE.width}" w:h="${PAGE.height}"/><w:pgMar w:top="${PAGE.margin}" w:right="${PAGE.margin}" w:bottom="${PAGE.margin}" w:left="${PAGE.margin}" w:header="600" w:footer="500" w:gutter="0"/><w:titlePg/></w:sectPr>`;

  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const PKG = 'http://schemas.openxmlformats.org/package/2006';
  const DOC = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  const part = (name: string, type: string): string => `<Override PartName="/${name}" ContentType="${type}"/>`;
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');

  const zip = new JSZip();
  zip.file('[Content_Types].xml', `${XML}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${part('word/document.xml', `${DOC}.document.main+xml`)}${part('word/styles.xml', `${DOC}.styles+xml`)}${part('word/numbering.xml', `${DOC}.numbering+xml`)}${part('word/settings.xml', `${DOC}.settings+xml`)}${part('word/footer1.xml', `${DOC}.footer+xml`)}${part('docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml')}</Types>`);
  zip.file('_rels/.rels', `${XML}<Relationships xmlns="${PKG}/relationships"><Relationship Id="doc" Type="${REL}/officeDocument" Target="word/document.xml"/><Relationship Id="core" Type="${PKG}/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  zip.file('docProps/core.xml', `${XML}<cp:coreProperties xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(data.title)}</dc:title><dc:subject>${esc(`${data.title} for ${data.instanceName}`)}</dc:subject><dc:creator>${esc(company)}</dc:creator><cp:lastModifiedBy>${esc(company)}</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`);
  zip.file('word/document.xml', `${XML}<w:document ${W_NS}><w:body>${body.join('')}${section}</w:body></w:document>`);
  zip.file('word/styles.xml', XML + styles);
  zip.file('word/numbering.xml', XML + numbering);
  zip.file('word/settings.xml', `${XML}<w:settings ${W_NS}><w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`);
  zip.file('word/footer1.xml', `${XML}<w:ftr ${W_NS}>${footer}</w:ftr>`);
  zip.file('word/_rels/document.xml.rels', `${XML}<Relationships xmlns="${PKG}/relationships">${['styles', 'numbering', 'settings'].map((n) => `<Relationship Id="${n}" Type="${REL}/${n}" Target="${n}.xml"/>`).join('')}<Relationship Id="footer" Type="${REL}/footer" Target="footer1.xml"/>${logo && logoSize ? `<Relationship Id="logo" Type="${REL}/image" Target="media/logo.png"/>` : ''}${links.map((url, i) => `<Relationship Id="link${i + 1}" Type="${REL}/hyperlink" Target="${esc(url)}" TargetMode="External"/>`).join('')}</Relationships>`);
  if (logo && logoSize) zip.file('word/media/logo.png', logo, { base64: true });

  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  writeFileSync(outputPath, buffer);
  return { filePath: outputPath, sizeBytes: buffer.length };
}
