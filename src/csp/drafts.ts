/**
 * propose_craft: write an authored craft folder for the user to review. It is not a published revision
 * and has no id, provenance or digest. The official CSP CLI mints those with `csp craft create`, and
 * publishing goes through its audit and the user's approval. NowAIKit never publishes.
 */
import { promises as fsp } from 'fs';
import { join, resolve, sep } from 'path';
import { CspError } from './json.js';
import { encodeCraftDocument } from './craft-document.js';
import { CRAFT_NAME_RE, CSP_KINDS } from './metadata.js';
import { redactSecrets, type Redaction } from './redact.js';

export interface ProposeInput {
  name: string;
  description: string;
  body: string;
  kinds?: string[];
  applicability_contexts?: string[];
  exclusion_contexts?: string[];
  tags?: string[];
}

const BODY_LIMIT = 65536;

function clean(s: string, all: Redaction[]): string {
  const r = redactSecrets(s);
  for (const x of r.redactions) {
    const hit = all.find((a) => a.kind === x.kind);
    if (hit) hit.count += x.count; else all.push({ ...x });
  }
  return r.text;
}

export async function proposeCraft(draftsDir: string, input: ProposeInput, now = new Date()) {
  const redactions: Redaction[] = [];
  if (typeof input.name !== 'string' || !CRAFT_NAME_RE.test(input.name)) throw new CspError('name must be lowercase words joined by hyphens, for example "gliderecord-slow-query-fix"');
  const description = clean(String(input.description ?? ''), redactions).trim();
  if (!description || /[\r\n]/.test(description) || [...description].length > 1024) throw new CspError('description must be one line of 1 to 1024 characters');
  const kinds = input.kinds?.length ? input.kinds : ['procedure'];
  for (const k of kinds) if (!(CSP_KINDS as readonly string[]).includes(k)) throw new CspError(`kind "${k}" must be one of ${CSP_KINDS.join(', ')}`);
  if (new Set(kinds).size !== kinds.length) throw new CspError('kinds must be unique');
  const list = (v: string[] | undefined, field: string, max: number) => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || v.length > 32) throw new CspError(`${field} takes at most 32 entries`);
    const out = [...new Set(v.map((x) => clean(String(x), redactions).trim()).filter(Boolean))];
    if (out.some((x) => [...x].length > max)) throw new CspError(`${field} entries are limited to ${max} characters`);
    return out.length ? out : undefined;
  };
  const applicability = list(input.applicability_contexts, 'applicability_contexts', 512);
  const exclusion = list(input.exclusion_contexts, 'exclusion_contexts', 512);
  const tags = list(input.tags, 'tags', 50);
  const body = clean(String(input.body ?? ''), redactions);
  if (!body.trim()) throw new CspError('body is required: write what worked, why, and when it applies');
  if (Buffer.byteLength(body, 'utf8') > BODY_LIMIT) throw new CspError('body is over 64 KiB');

  // Authored frontmatter: no csp_spec, id or provenance. `csp craft create` adds those.
  const metadata: Record<string, unknown> = { name: input.name, description, kinds };
  if (applicability) metadata.applicability_contexts = applicability;
  if (exclusion) metadata.exclusion_contexts = exclusion;
  if (tags) metadata.tags = tags;
  const doc = encodeCraftDocument(metadata, body.endsWith('\n') ? body : `${body}\n`);

  const root = resolve(draftsDir);
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const dir = join(root, `${input.name}-${stamp}`);
  if (!dir.startsWith(root + sep)) throw new CspError('draft folder would fall outside the drafts directory');
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'CRAFT.md');
  await fsp.writeFile(file, doc, { encoding: 'utf8', mode: 0o600, flag: 'wx' });

  return {
    status: 'draft_written',
    published: false,
    draft_folder: dir,
    file,
    redactions,
    craft_md: doc,
    next_steps: [
      'Show the user the draft and the redactions, and fix anything that still identifies a person, customer, instance or account.',
      `When the user approves, create it in their CSP draft store: csp craft create "${dir}"`,
      'Then audit and publish with the CSP CLI (csp craft audit, csp craft clean, csp craft publish). Publishing needs the user\'s approval of the exact revision.',
    ],
  };
}
