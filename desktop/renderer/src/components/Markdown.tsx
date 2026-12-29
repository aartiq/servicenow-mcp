import React from 'react';
import { api } from '../api.js';

/** Draws the Markdown an AI writes: headings, lists, tables, code, links. No HTML is ever passed through. */
const INLINE = /(`[^`\n]+`|\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/(?:[^\s()]|\([^\s()]*\))+\))/g;

function inline(text: string): React.ReactNode[] {
  return text.split(INLINE).map((p, i) => {
    if (/^`[^`]+`$/.test(p)) return <code key={i}>{p.slice(1, -1)}</code>;
    if (/^\*\*[^*]+\*\*$/.test(p)) return <strong key={i}>{p.slice(2, -2)}</strong>;
    const link = p.match(/^\[([^\]]+)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)\)$/);
    if (link) return <a key={i} href={link[2]} onClick={e => { e.preventDefault(); void api.openExternal(link[2]); }}>{link[1]}</a>;
    return p;
  });
}

const cells = (row: string): string[] => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
const isRule = (row: string | undefined): boolean => Boolean(row && /^\s*\|?[\s:|-]*-[\s:|-]*$/.test(row) && row.includes('|'));
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

export default function Markdown({ text }: { text: string }): React.ReactElement {
  const lines = text.replace(/\r/g, '').split('\n');
  const out: React.ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (/^\s*```/.test(line)) {
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) code.push(lines[i]);
      i++;
      out.push(<pre key={i}><code>{code.join('\n')}</code></pre>);
    } else if (heading) {
      i++;
      out.push(React.createElement(`h${Math.min(heading[1].length + 1, 6)}`, { key: i }, inline(heading[2])));
    } else if (line.includes('|') && isRule(lines[i + 1])) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i++) rows.push(cells(lines[i]));
      out.push(
        <div key={i} className="md-table"><table>
          <thead><tr>{head.map((c, n) => <th key={n}>{inline(c)}</th>)}</tr></thead>
          <tbody>{rows.map((r, n) => <tr key={n}>{r.map((c, m) => <td key={m}>{inline(c)}</td>)}</tr>)}</tbody>
        </table></div>,
      );
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      i++;
      out.push(<hr key={i} />);
    } else if (ITEM.test(line)) {
      const items: React.ReactNode[] = [];
      for (let m = line.match(ITEM); m; m = lines[i]?.match(ITEM) ?? null) {
        i++;
        const more: string[] = [];
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !ITEM.test(lines[i])) more.push(lines[i++].trim());
        items.push(
          <div key={i} className="md-item" style={{ marginLeft: Math.min(m[1].length, 8) * 8 }}>
            <span>{/\d/.test(m[2]) ? m[2] : '•'}</span>
            <div>{inline(m[3])}{more.map((t, n) => <div key={n}>{inline(t)}</div>)}</div>
          </div>,
        );
      }
      out.push(<div key={`l${i}`} className="md-list">{items}</div>);
    } else if (!line.trim()) {
      i++;
    } else {
      const para = [line];
      for (i++; i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*```)/.test(lines[i]) && !ITEM.test(lines[i]) && !(lines[i].includes('|') && isRule(lines[i + 1])); i++) para.push(lines[i]);
      out.push(<p key={i}>{inline(para.join('\n'))}</p>);
    }
  }
  return <div className="md">{out}</div>;
}
