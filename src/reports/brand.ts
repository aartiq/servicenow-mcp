/**
 * NowAIKit brand constants for report generation.
 * Colors, logo, and utility functions for building branded reports.
 */
import type { Severity, BrandKit, BrandOverrides } from './types.js';

export const BRAND = {
  teal: '#00D4AA',
  tealDark: '#00B899',
  /** Teal for text on a light ground: the bright teal is too pale to read there. */
  tealText: '#007A62',
  /** The dark ground of covers. */
  ink: '#0A1628',
  navy: '#0F4C81',
  navyLight: '#1A5A94',
  white: '#FFFFFF',
  offWhite: '#F8FAFB',
  gray: '#8B949E',
  grayLight: '#E1E4E8',
  grayDark: '#30363D',
  text: '#24292F',
  textLight: '#57606A',

  // Severity palette
  critical: '#E8466A',
  high: '#FF6B35',
  medium: '#FFB020',
  low: '#0F4C81',
  info: '#8B949E',

  // Health status
  healthy: '#10B981',
  degraded: '#FFB020',
  criticalHealth: '#E8466A',
} as const;

/**
 * Merge caller branding overrides with the NowAIKit defaults into a resolved BrandKit.
 * Overrides come from CLI flags, env vars, or the SDK. Anything not provided stays NowAIKit.
 * A leading '#' on the accent colour is normalised in/out by the generators as needed.
 */
export function resolveBrand(overrides?: BrandOverrides): BrandKit {
  const accent = (overrides?.accentColor || BRAND.teal).trim();
  return {
    company: (overrides?.company || 'NowAIKit').trim(),
    accent: /^#/.test(accent) ? accent : `#${accent}`,
    logoBase64: overrides?.logoBase64,
    footer: overrides?.footer,
  };
}

/** Relative luminance (WCAG) of a hex colour. */
function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0').slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = (parseInt(full.slice(i, i + 2), 16) || 0) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** Mix a hex colour towards black (amount below 0) or white (above 0). */
function shade(hex: string, amount: number): string {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0').slice(0, 6);
  const to = amount < 0 ? 0 : 255;
  const k = Math.abs(amount);
  return '#' + [0, 2, 4].map((i) => {
    const v = parseInt(full.slice(i, i + 2), 16) || 0;
    return Math.round(v + (to - v) * k).toString(16).padStart(2, '0');
  }).join('').toUpperCase();
}

/** The colour of links and accent text on a light page: NowAIKit's text teal, or the readable dark version of the caller's accent. */
export function reportLinkColor(brand?: BrandKit): string {
  const accent = brand?.accent || BRAND.teal;
  return accent.toUpperCase() === BRAND.teal ? BRAND.tealText : reportPalette(brand).heading;
}

/** The colours a report uses for headings and covers: NowAIKit navy, or a readable dark version of the caller's accent. */
export function reportPalette(brand?: BrandKit): { heading: string; cover: string; onCover: string } {
  const accent = brand?.accent || BRAND.teal;
  if (accent.toUpperCase() === BRAND.teal) return { heading: BRAND.navy, cover: BRAND.ink, onCover: BRAND.teal };
  let dark = accent;
  for (let i = 0; i < 12 && 1.05 / (luminance(dark) + 0.05) < 7; i++) dark = shade(dark, -0.12);
  return { heading: dark, cover: dark, onCover: shade(accent, 0.8) };
}

/** Pixel size of a base64 PNG (from its header), so a logo keeps its shape. */
export function pngSize(base64: string): { width: number; height: number } | undefined {
  const b = Buffer.from(base64.slice(0, 64), 'base64');
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47) return undefined;
  const width = b.readUInt32BE(16);
  const height = b.readUInt32BE(20);
  return width && height ? { width, height } : undefined;
}

/** Map severity to brand color hex. */
export function severityColor(severity: Severity): string {
  return BRAND[severity] ?? BRAND.info;
}

/** Map severity to human label with consistent casing. */
export function severityLabel(severity: Severity): string {
  return severity.toUpperCase();
}

/** Build a clickable ServiceNow record link by sys_id. */
export function buildRecordLink(instanceUrl: string, table: string, sysId: string): string {
  const base = instanceUrl.replace(/\/$/, '');
  return `${base}/${table}.do?sys_id=${sysId}`;
}

/** Map record number prefixes to ServiceNow table names. */
const RECORD_PREFIXES: Record<string, string> = {
  INC: 'incident', CHG: 'change_request', PRB: 'problem', RITM: 'sc_req_item',
  REQ: 'sc_request', STASK: 'sc_task', SCTASK: 'sc_task', KB: 'kb_knowledge',
  TASK: 'task', PTASK: 'pm_project_task', PRJ: 'pm_project',
};

/** Markdown link: [label](http(s)://...). An address may hold one level of brackets: ServiceNow list links use gs.daysAgo(90) in the filter. */
const MARKDOWN_LINK_RE = /\[([^\]\n]{1,200})\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\)/g;

/** A bare http(s) URL. */
const BARE_URL_RE = /https?:\/\/(?:[^\s()<>\]]|\([^\s()<>\]]*\))+/g;

/** A ServiceNow record URL: https://host/<table>.do?sys_id=<32 hex>. */
const RECORD_URL_RE = /https?:\/\/[^\s)]+\/([a-z0-9_]+)\.do\?sys_id=([0-9a-f]{32})/i;

/** The table and sys_id of the first ServiceNow record URL in a text, if any. */
export function findRecordRef(text: string): { table: string; sysId: string } | null {
  const m = RECORD_URL_RE.exec(text);
  return m ? { table: m[1]!, sysId: m[2]! } : null;
}

/** Regex matching ServiceNow record numbers like INC0000052, CHG0040003, PRB0000011. */
const RECORD_NUMBER_RE = /\b(INC|CHG|PRB|RITM|REQ|STASK|SCTASK|KB|TASK|PTASK|PRJ)\d{5,10}\b/g;

/** Regex matching sys_properties like glide.ui.session_timeout, glide.db.max_get. */
const SYS_PROPERTY_RE = /\b(glide\.\w+(?:\.\w+)*)\b/g;

/** Regex matching sn_* scoped properties like sn_hr_core.config, sn_cmdb.health.enabled. */
const SN_PROPERTY_RE = /\b(sn_\w+\.\w+(?:\.\w+)*)\b/g;

/** Regex matching plugin IDs like com.snc.cmdb, com.glide.email. */
const PLUGIN_ID_RE = /\b(com\.(?:snc|glide|service_now|servicenow)\.\w+(?:\.\w+)*)\b/g;

/** Table names by their prefix. Words such as "tasks" and columns such as sys_id are not tables. */
const TABLE_NAME_RE = /\b(?!sys_(?:ids?|created_(?:on|by)|updated_(?:on|by)|mod_count|class_name|domain|domain_path|tags)\b)((?:cmdb_ci|sys_|sc_|sn_|task_|incident_|problem_|kb_|alm_|ast_|pm_|rm_)\w+|cmdb_ci|change_request(?:_\w+)?)\b/g;

/** Build a link to a ServiceNow record by its number (uses sysparm_query lookup). */
export function buildRecordNumberLink(instanceUrl: string, recordNumber: string): string | null {
  const prefix = Object.keys(RECORD_PREFIXES).find(p => recordNumber.startsWith(p));
  if (!prefix) return null;
  const table = RECORD_PREFIXES[prefix];
  const base = instanceUrl.replace(/\/$/, '');
  return `${base}/nav_to.do?uri=${table}.do%3Fsysparm_query%3Dnumber%3D${recordNumber}`;
}

/** Build a link to a sys_properties record by name. */
export function buildPropertyLink(instanceUrl: string, name: string): string {
  const base = instanceUrl.replace(/\/$/, '');
  return `${base}/nav_to.do?uri=sys_properties.do%3Fsysparm_query%3Dname%3D${name}`;
}

/** Build a link to a plugin record by ID. */
export function buildPluginLink(instanceUrl: string, pluginId: string): string {
  const base = instanceUrl.replace(/\/$/, '');
  return `${base}/nav_to.do?uri=v_plugin.do%3Fsysparm_query%3Did%3D${pluginId}`;
}

/** Build a link to a table definition by name. */
export function buildTableLink(instanceUrl: string, tableName: string): string {
  const base = instanceUrl.replace(/\/$/, '');
  return `${base}/nav_to.do?uri=sys_db_object.do%3Fsysparm_query%3Dname%3D${tableName}`;
}

/** Entity match with resolved link URL. */
interface EntityMatch {
  start: number;
  end: number;
  text: string;
  link: string;
}

/**
 * Find all linkable ServiceNow entities in text. Runs patterns in priority order
 * and skips overlapping matches so no entity is double-linked.
 */
export function findAllEntityMatches(text: string, instanceUrl: string): EntityMatch[] {
  const matches: EntityMatch[] = [];

  // 0. Markdown links [label](https://...) show the label and link to the URL; bare URLs link to themselves.
  for (const m of text.matchAll(MARKDOWN_LINK_RE)) {
    matches.push({ start: m.index!, end: m.index! + m[0].length, text: m[1]!.replace(/[*`]/g, ''), link: m[2]! });
  }
  for (const m of text.matchAll(BARE_URL_RE)) {
    const url = m[0].replace(/[.,;:!?'"]+$/, '');
    matches.push({ start: m.index!, end: m.index! + url.length, text: url, link: url });
  }

  // 1. Record numbers (highest priority)
  for (const m of text.matchAll(RECORD_NUMBER_RE)) {
    const link = buildRecordNumberLink(instanceUrl, m[0]);
    if (link) matches.push({ start: m.index!, end: m.index! + m[0].length, text: m[0], link });
  }

  // 2. Plugin IDs (before properties to avoid com.snc.x matching sn_ patterns)
  for (const m of text.matchAll(PLUGIN_ID_RE)) {
    matches.push({ start: m.index!, end: m.index! + m[0].length, text: m[0], link: buildPluginLink(instanceUrl, m[0]) });
  }

  // 3. glide.* sys_properties
  for (const m of text.matchAll(SYS_PROPERTY_RE)) {
    matches.push({ start: m.index!, end: m.index! + m[0].length, text: m[0], link: buildPropertyLink(instanceUrl, m[0]) });
  }

  // 4. sn_* scoped properties
  for (const m of text.matchAll(SN_PROPERTY_RE)) {
    matches.push({ start: m.index!, end: m.index! + m[0].length, text: m[0], link: buildPropertyLink(instanceUrl, m[0]) });
  }

  // 5. Table names (lowest priority, most prone to false positives)
  for (const m of text.matchAll(TABLE_NAME_RE)) {
    matches.push({ start: m.index!, end: m.index! + m[0].length, text: m[0], link: buildTableLink(instanceUrl, m[0]) });
  }

  // Sort by start position, then deduplicate overlapping matches (keep first = highest priority)
  matches.sort((a, b) => a.start - b.start);
  const deduped: EntityMatch[] = [];
  let lastEnd = -1;
  for (const m of matches) {
    if (m.start >= lastEnd) {
      deduped.push(m);
      lastEnd = m.end;
    }
  }

  return deduped;
}

/** A piece of report text: plain, bold, or a link. */
export interface TextRun { text: string; bold?: boolean; link?: string }

/** Text without the markdown marks that only mean something on screen: `code` and *emphasis*. */
export function plainMarks(text: string): string {
  return text.replace(/`([^`\n]+)`/g, '$1').replace(/(?<![\w*])\*([^*\s][^*\n]*?)\*(?![\w*])/g, '$1');
}

/** The words shown for a link: a record URL reads as "incident record", everything else as written. */
function linkLabel(match: EntityMatch): string {
  const record = match.text === match.link ? findRecordRef(match.link) : null;
  return record ? `${record.table} record` : match.text;
}

/**
 * Split report text into runs. Markdown **bold** becomes bold, code marks go, and record numbers, properties,
 * plugins, tables and URLs become links. Every report format draws these runs in its own way.
 */
export function textRuns(text: string, instanceUrl: string): TextRun[] {
  const runs: TextRun[] = [];
  for (const part of text.split(/(\*\*[^*]+\*\*)/)) {
    if (!part) continue;
    const bold = /^\*\*[^*]+\*\*$/.test(part);
    const words = plainMarks(bold ? part.slice(2, -2) : part);
    const push = (t: string, link?: string) => { if (t) runs.push({ text: t, ...(bold ? { bold } : {}), ...(link ? { link } : {}) }); };
    let last = 0;
    for (const match of findAllEntityMatches(words, instanceUrl)) {
      push(words.slice(last, match.start));
      push(linkLabel(match), match.link);
      last = match.end;
    }
    push(words.slice(last));
  }
  return runs;
}

/** Let long ids, names and URLs wrap inside a narrow cell, after punctuation where there is any. Links keep their full target. */
export function breakLongTokens(text: string): string {
  return text.replace(/\S{21,}/g, (token) => token
    .replace(/([/?&=._:-])(?=\w)/g, '$1\u200B')
    .replace(/[^\s\u200B]{17,}/g, (piece) => piece.replace(/(.{16})(?=.)/g, '$1\u200B')));
}

/** Report text as pdfmake segments: one object for plain text, an array when it holds bold words or links. */
export function linkifyTextPdf(text: string, instanceUrl: string, baseStyle: Record<string, any> = {}, linkColor: string = BRAND.tealText): any {
  const segments = textRuns(text, instanceUrl).map((run) => ({
    text: breakLongTokens(run.text),
    ...baseStyle,
    ...(run.bold ? { bold: true } : {}),
    ...(run.link ? { color: linkColor, decoration: 'underline', link: run.link } : {}),
  }));
  if (segments.length === 0) return { text: '', ...baseStyle };
  return segments.length === 1 && !segments[0]!.link && !segments[0]!.bold ? segments[0] : segments;
}

/** Report text as pptxgenjs text parts. */
export function linkifyTextPptx(
  text: string,
  instanceUrl: string,
  baseOpts: Record<string, any> = {},
  linkColor: string = BRAND.tealText,
): Array<{ text: string; options: Record<string, any> }> {
  const { breakLine, ...opts } = baseOpts;
  const parts: Array<{ text: string; options: Record<string, any> }> = textRuns(text, instanceUrl).map((run) => ({
    text: run.text,
    options: {
      ...opts,
      ...(run.bold ? { bold: true } : {}),
      ...(run.link ? { color: linkColor.replace('#', ''), underline: { style: 'sng' }, hyperlink: { url: run.link } } : {}),
    },
  }));
  if (parts.length === 0) return [{ text: '', options: baseOpts }];
  // A line break belongs to the last part only, or every link would start a new line.
  if (breakLine) parts.at(-1)!.options.breakLine = true;
  return parts;
}

/** Font sizes used in reports */
export const FONT_SIZES = {
  title: 28,
  subtitle: 16,
  sectionHeader: 18,
  body: 11,
  small: 9,
  caption: 8,
} as const;
