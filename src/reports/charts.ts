/**
 * Zero-dependency SVG chart generators for PDF reports.
 * pdfmake supports SVG natively — no canvas/browser needed.
 * pptxgenjs has its own chart API, so these are PDF-only.
 */
import type { Severity } from './types.js';
import { severityColor, BRAND } from './brand.js';

const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

/** Escape XML special characters for safe SVG text content. */
function escXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Generate an SVG pie chart for severity distribution. */
export function severityPieChart(
  counts: Record<Severity, number>,
  size = 200
): string {
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (total === 0) {
    return `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg">
      <circle cx="${size / 2}" cy="${size / 2}" r="${size / 2 - 10}" fill="${BRAND.grayLight}" />
      <text x="${size / 2}" y="${size / 2}" text-anchor="middle" dy="4" font-size="12" fill="${BRAND.textLight}">No findings</text>
    </svg>`;
  }

  const cx = size / 2;
  const cy = size / 2;
  const radius = size / 2 - 10;
  let startAngle = -Math.PI / 2; // Start from top

  const paths: string[] = [];
  const labels: string[] = [];

  for (const sev of SEVERITY_ORDER) {
    const count = counts[sev];
    if (count === 0) continue;

    const sliceAngle = (count / total) * 2 * Math.PI;
    const endAngle = startAngle + sliceAngle;

    const x1 = cx + radius * Math.cos(startAngle);
    const y1 = cy + radius * Math.sin(startAngle);
    const x2 = cx + radius * Math.cos(endAngle);
    const y2 = cy + radius * Math.sin(endAngle);

    const largeArc = sliceAngle > Math.PI ? 1 : 0;
    const color = severityColor(sev);

    paths.push(
      `<path d="M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z" fill="${color}" stroke="white" stroke-width="1.5"/>`
    );

    // Label at midpoint of arc
    const midAngle = startAngle + sliceAngle / 2;
    const labelRadius = radius * 0.65;
    const lx = cx + labelRadius * Math.cos(midAngle);
    const ly = cy + labelRadius * Math.sin(midAngle);
    const pct = Math.round((count / total) * 100);
    if (pct >= 5) {
      labels.push(
        `<text x="${lx}" y="${ly}" text-anchor="middle" dy="4" font-size="10" font-weight="bold" fill="white">${count}</text>`
      );
    }

    startAngle = endAngle;
  }

  // Legend
  const legendY = size + 8;
  const perRow = Math.max(1, Math.floor((size - 10) / 78)); // as many as fit without cutting "Medium (12)"
  const legendItems = SEVERITY_ORDER
    .filter(s => counts[s] > 0)
    .map((sev, i) => {
      const x = 10 + (i % perRow) * 78;
      const y = legendY + Math.floor(i / perRow) * 16;
      return `<rect x="${x}" y="${y}" width="10" height="10" rx="2" fill="${severityColor(sev)}"/>
        <text x="${x + 14}" y="${y + 9}" font-size="9" fill="${BRAND.text}">${escXml(sev.charAt(0).toUpperCase() + sev.slice(1))} (${counts[sev]})</text>`;
    });

  const legendHeight = Math.ceil(SEVERITY_ORDER.filter(s => counts[s] > 0).length / perRow) * 16 + 8;
  const totalHeight = size + legendHeight + 12;

  return `<svg width="${size}" height="${totalHeight}" xmlns="http://www.w3.org/2000/svg">
    ${paths.join('\n    ')}
    ${labels.join('\n    ')}
    ${legendItems.join('\n    ')}
  </svg>`;
}

/** Cuts a label to the room it has. East Asian characters are twice as wide as Latin ones. */
function shortLabel(label: string): string {
  const chars = [...label];
  const width = (c: string): number => /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/.test(c) ? 1.7 : 1;
  if (chars.reduce((sum, c) => sum + width(c), 0) <= 18) return label;
  let used = 0;
  const kept = chars.filter((c) => (used += width(c)) <= 16);
  return `${kept.join('').trimEnd()}...`;
}

/** A horizontal bar chart of the categories as pdfmake content. The labels are normal text, so every language works. */
export function categoryBars(breakdown: Record<string, number>, color: string = BRAND.teal): any {
  const entries = Object.entries(breakdown).sort((a, b) => b[1] - a[1]).slice(0, 10);
  if (!entries.length) return { text: 'No categories', fontSize: 12, color: BRAND.textLight };
  const most = Math.max(...entries.map(([, n]) => n));
  return {
    table: {
      widths: [115, '*'],
      body: entries.map(([category, count]) => [
        { text: shortLabel(category), fontSize: 10, color: BRAND.text, alignment: 'right', margin: [0, 5, 0, 0] },
        {
          columns: [
            { canvas: [{ type: 'rect', x: 0, y: 0, w: Math.max((count / most) * 120, 2), h: 22, r: 3, color, fillOpacity: 0.85 }], width: 'auto' },
            { text: String(count), fontSize: 10, color: BRAND.textLight, margin: [0, 5, 0, 0], width: 'auto' },
          ],
          columnGap: 5,
        },
      ]),
    },
    layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 0, paddingRight: (i: number) => (i === 0 ? 5 : 0), paddingTop: () => 2, paddingBottom: () => 2 },
  };
}
