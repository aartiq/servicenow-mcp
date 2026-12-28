import { describe, it, expect } from 'vitest';
import { severityPieChart, categoryBars } from '../../src/reports/charts.js';

describe('severityPieChart', () => {
  it('generates valid SVG string', () => {
    const counts = { critical: 2, high: 3, medium: 5, low: 1, info: 4 };
    const svg = severityPieChart(counts);
    expect(svg).toContain('<svg');
    expect(svg).toContain('</svg>');
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
  });

  it('includes pie slices as paths', () => {
    const counts = { critical: 2, high: 3, medium: 0, low: 0, info: 0 };
    const svg = severityPieChart(counts);
    expect(svg).toContain('<path');
    expect(svg).toContain('#E8466A'); // critical color
    expect(svg).toContain('#FF6B35'); // high color
  });

  it('handles all-zero counts', () => {
    const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    const svg = severityPieChart(counts);
    expect(svg).toContain('No findings');
  });

  it('handles single severity', () => {
    const counts = { critical: 5, high: 0, medium: 0, low: 0, info: 0 };
    const svg = severityPieChart(counts);
    expect(svg).toContain('<path');
    expect(svg).toContain('#E8466A');
  });

  it('accepts custom size parameter', () => {
    const counts = { critical: 1, high: 1, medium: 1, low: 1, info: 1 };
    const svg = severityPieChart(counts, 300);
    expect(svg).toContain('width="300"');
  });
});

describe('categoryBars', () => {
  const rows = (breakdown: Record<string, number>) => categoryBars(breakdown).table.body.map(([label, bar]: any[]) => ({ label: label.text, width: bar.columns[0].canvas[0].w, count: bar.columns[1].text }));

  it('draws one bar per category in the brand colour, longest first', () => {
    expect(rows({ A: 1, B: 10, C: 5 })).toEqual([{ label: 'B', width: 120, count: '10' }, { label: 'C', width: 60, count: '5' }, { label: 'A', width: 12, count: '1' }]);
    expect(JSON.stringify(categoryBars({ A: 1 }))).toContain('#00D4AA');
  });

  it('handles an empty breakdown', () => {
    expect(categoryBars({}).text).toBe('No categories');
  });

  it('cuts long names, and Japanese ones sooner because the characters are wider', () => {
    expect(rows({ 'Very Long Category Name That Exceeds Limit': 5 })[0].label).toBe('Very Long Catego...');
    expect(rows({ 'ビジネスルールがループ内で検索を実行': 5 })[0].label).toBe('ビジネスルールがル...');
    expect(rows({ 'ビジネスルール': 5 })[0].label).toBe('ビジネスルール');
  });
});

describe('pie chart legend', () => {
  it('keeps every label inside the picture', () => {
    for (const size of [160, 180, 200]) {
      const svg = severityPieChart({ critical: 1, high: 2, medium: 12, low: 1, info: 3 }, size);
      const labels = [...svg.matchAll(/<text x="([\d.]+)" y="[\d.]+" font-size="9"[^>]*>([^<]+)</g)];
      expect(labels).toHaveLength(5);
      for (const [, x, text] of labels) expect(Number(x) + text.length * 4.9).toBeLessThanOrEqual(size);
    }
  });
});
