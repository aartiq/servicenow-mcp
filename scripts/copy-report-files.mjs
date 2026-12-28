// Puts what reports need next to the built code: the fonts, and the PowerPoint library as one file.
// The library lists packages it never loads. Shipping its file means nobody has to install them.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const fonts = join(root, 'dist', 'fonts');
rmSync(fonts, { recursive: true, force: true });
cpSync(join(root, 'assets', 'fonts'), fonts, { recursive: true });

const lib = join(root, 'node_modules', 'pptxgenjs');
const { version } = JSON.parse(readFileSync(join(lib, 'package.json'), 'utf8'));
const code = readFileSync(join(lib, 'dist', 'pptxgen.es.js'), 'utf8');
const imports = [...code.matchAll(/^import .* from '(.+)';$/gm)].map((m) => m[1]);
if (imports.join() !== 'jszip') throw new Error(`pptxgenjs ${version} now loads: ${imports.join(', ')}. Check scripts/copy-report-files.mjs.`);
const vendor = join(root, 'dist', 'vendor');
mkdirSync(vendor, { recursive: true });
const licence = readFileSync(join(lib, 'LICENSE'), 'utf8').trim();
writeFileSync(join(vendor, 'pptxgen.js'), `/*\npptxgenjs ${version}\n\n${licence}\n*/\n${code.replace(/^\/\/# sourceMappingURL=.*$/m, '')}`);
console.log(`Copied the report fonts and pptxgenjs ${version} into dist`);
