import { describe, it, expect } from 'vitest';
import { linkifyTextPdf, linkifyTextPptx, reportLinkColor } from '../../src/reports/brand.js';

describe('linkifyTextPdf markdown bold', () => {
  it('renders **bold** as a bold run without asterisks', () => {
    const runs = linkifyTextPdf('**The KEV date was missed.** All items closed.', 'https://example.service-now.com');
    expect(Array.isArray(runs)).toBe(true);
    expect(runs[0]).toMatchObject({ text: 'The KEV date was missed.', bold: true });
    expect(JSON.stringify(runs)).not.toContain('**');
  });
  it('keeps plain text unchanged', () => {
    expect(linkifyTextPdf('No markers here', 'https://example.service-now.com')).toMatchObject({ text: 'No markers here' });
  });
});

describe('link colour in branded reports', () => {
  const url = 'https://example.service-now.com';
  it('uses the customer colour when there is one, and the readable teal otherwise', () => {
    expect(reportLinkColor()).toBe('#007A62');
    const link = reportLinkColor({ company: 'Acme', accent: '#2563EB' } as Parameters<typeof reportLinkColor>[0]);
    expect(link).not.toBe('#007A62');
    const pdf = linkifyTextPdf('**See INC0010001** today', url, {}, link) as Array<{ text: string; color?: string; link?: string }>;
    expect(pdf.find((r) => r.link)?.color).toBe(link);
    const slide = linkifyTextPptx('See INC0010001', url, {}, link);
    expect(slide.find((r) => r.options.hyperlink)?.options.color).toBe(link.replace('#', ''));
  });
});
