// Writes assets/fonts/coverage.json: which characters each report font has. Run it after changing a font file.
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'fonts');
const fontkit = createRequire(import.meta.url)('fontkit');
const ranges = (font) => {
  const points = [...font.characterSet].filter((c) => c > 0x7f).sort((a, b) => a - b);
  const out = [];
  let last = 0;
  for (let i = 0; i < points.length;) {
    let n = 1;
    while (points[i + n] === points[i] + n) n++;
    out.push((points[i] - last).toString(36) + (n > 1 ? `-${n.toString(36)}` : ''));
    last = points[i] + n - 1;
    i += n;
  }
  return out.join(',');
};
const roboto = JSON.parse(JSON.stringify(createRequire(import.meta.url)('pdfmake/fonts/Roboto.js')));
const files = { roboto: roboto.Roboto.normal };
for (const k of ['jp', 'sc', 'tc', 'kr', 'thai', 'hebrew', 'arabic', 'devanagari', 'symbols', 'symbols-2']) files[k] = join(dir, `${k}-400.ttf.br`);
const coverage = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, ranges(fontkit.create(f.endsWith('.br') ? brotliDecompressSync(readFileSync(f)) : readFileSync(f)))]));
writeFileSync(join(dir, 'coverage.json'), `${JSON.stringify(coverage)}\n`);
console.log(Object.entries(coverage).map(([k, v]) => `${k} ${v.length}`).join(', '));
