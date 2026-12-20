/**
 * Craft metadata validation for CSP 0.19.0 (data-model.md#craft-metadata). Covers the required fields,
 * lexical rules, provenance, preferences, evidence references and lifecycle objects. It does not run the
 * full JSON Schemas; see docs/CSP.md for what is checked.
 */
import { CspError, isPlainObject } from './json.js';

export const SPEC_VERSION = '0.19.0';
const R = 'data-model.md#craft-metadata';

export const CRAFT_ID_RE = /^craft_[0-7][0-9abcdefghjkmnpqrstvwxyz]{9}[89][0-9abcdefghjkmnpqrstvwxyz]{2}[89abrstv][0-9abcdefghjkmnpqrstvwxyz]{12}$/;
export const CRAFT_NAME_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*(__[a-z][a-z0-9]*(-[a-z0-9]+)*)?$/;
const DESCRIPTION_BAD = /[\n\u000B\u000C\r\u001C-\u001E\u0085\u2028\u2029]/;
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):([0-5]\d)\.\d{3}Z$/;
const USER_URI_RE = /^[^/\x00-\x20\x7f\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+\/[^/\x00-\x20\x7f\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/;
export const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const TAG_RE = /^[^\x00-\x20\x7f-\x9f\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ud800-\udfff](?:[^\x00-\x1f\x7f-\x9f\u2028\u2029\ud800-\udfff]*[^\x00-\x20\x7f-\x9f\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ud800-\udfff])?$/;
const EXT_KEY_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\/[A-Za-z0-9](?:[-A-Za-z0-9_.]*[A-Za-z0-9])?$/;
const PREF_KEY_RE = /^[a-z][a-z0-9_]*$/;
export const CSP_KINDS = ['insight', 'failure', 'procedure', 'intention', 'note'] as const;

const DEFINED_FIELDS = new Set([
  'csp_spec', 'id', 'kinds', 'name', 'description', 'applicability_contexts', 'exclusion_contexts', 'tags',
  'preferences', 'effort', 'evidence', 'funding', 'related_crafts', 'provenance', 'extensions',
]);

function fail(msg: string, rule = R): never { throw new CspError(msg, rule); }

export function isValidDateTime(s: unknown): boolean {
  if (typeof s !== 'string') return false;
  const m = DATETIME_RE.exec(s);
  if (!m) return false;
  const [y, mo, d, h, mi] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])];
  if (mo < 1 || mo > 12 || h > 23 || mi > 59) return false;
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return d >= 1 && d <= days;
}

export function isUserUri(s: unknown): boolean {
  return typeof s === 'string' && USER_URI_RE.test(s);
}

function checkKind(k: unknown): void {
  if (typeof k !== 'string') fail('kinds entries must be strings');
  if ((CSP_KINDS as readonly string[]).includes(k)) return;
  if (k.length <= 317 && EXT_KEY_RE.test(k) && k.split('/')[0]!.length <= 253 && k.split('/')[1]!.length <= 63) return;
  fail(`unknown kind "${k}" (use a CSP kind or an extension key such as example.com/name)`, 'data-model.md#kinds');
}

function stringList(v: unknown, field: string, opts: { min?: number; max?: number; itemMax?: number; item?: RegExp }): string[] {
  if (!Array.isArray(v)) fail(`${field} must be a list`);
  if (opts.min !== undefined && v.length < opts.min) fail(`${field} needs at least ${opts.min} item(s)`);
  if (opts.max !== undefined && v.length > opts.max) fail(`${field} allows at most ${opts.max} items`);
  const seen = new Set<string>();
  for (const s of v) {
    if (typeof s !== 'string' || s.length < 1) fail(`${field} entries must be non-empty strings`);
    if (opts.itemMax !== undefined && [...s].length > opts.itemMax) fail(`${field} entries are limited to ${opts.itemMax} characters`);
    if (opts.item && !opts.item.test(s)) fail(`${field} entry "${s}" is not valid`);
    if (seen.has(s)) fail(`${field} entries must be unique`);
    seen.add(s);
  }
  return v as string[];
}

function checkEnvironment(env: unknown, where: string): void {
  if (!isPlainObject(env) || Object.keys(env).length === 0) fail(`${where}.environment must be a non-empty map`);
  for (const [k, v] of Object.entries(env)) {
    if (typeof v !== 'string') fail(`${where}.environment.${k} must be a string`);
  }
}

/** Validate a parsed metadata mapping. Returns the number of unknown top-level keys, which callers withhold. */
export function validateCraftMetadata(md: Record<string, unknown>, opts: { assetPaths?: Set<string>; body?: string } = {}): { unknownKeys: number } {
  for (const [k, v] of Object.entries(md)) {
    if (v === null && DEFINED_FIELDS.has(k)) fail(`${k} must not be null`);
  }
  if (typeof md.csp_spec !== 'string' || !md.csp_spec) fail('csp_spec is required');
  if (typeof md.id !== 'string' || !CRAFT_ID_RE.test(md.id)) fail('id must be a craft TypeID with a UUIDv4 suffix', 'data-model.md#lexical-rules');
  if (!Array.isArray(md.kinds) || md.kinds.length < 1) fail('kinds needs at least one kind');
  if (new Set(md.kinds).size !== md.kinds.length) fail('kinds must be unique', 'data-model.md#kinds');
  md.kinds.forEach(checkKind);
  if (typeof md.name !== 'string' || !CRAFT_NAME_RE.test(md.name)) fail('name must be lowercase words joined by hyphens', 'data-model.md#names');
  if (typeof md.description !== 'string' || md.description.length < 1 || [...md.description].length > 1024 || DESCRIPTION_BAD.test(md.description)) {
    fail('description must be a single line of 1 to 1024 characters', 'data-model.md#descriptions');
  }
  if ('applicability_contexts' in md) stringList(md.applicability_contexts, 'applicability_contexts', { min: 1, max: 32, itemMax: 512 });
  if ('exclusion_contexts' in md) stringList(md.exclusion_contexts, 'exclusion_contexts', { max: 32, itemMax: 512 });
  if ('tags' in md) {
    const tags = stringList(md.tags, 'tags', { item: TAG_RE });
    if (tags.some((t) => [...t].length > 50)) fail('tags are limited to 50 characters');
  }

  // Provenance: chronological, created first, revised events carry a parent.
  if (!Array.isArray(md.provenance) || md.provenance.length < 1) fail('provenance needs at least one event', 'data-model.md#provenance');
  let lastAt = '';
  md.provenance.forEach((ev, i) => {
    const where = `provenance[${i}]`;
    if (!isPlainObject(ev)) fail(`${where} must be a mapping`, 'data-model.md#provenance');
    for (const k of Object.keys(ev)) if (!['action', 'at', 'by', 'parent', 'environment'].includes(k)) fail(`${where} has unknown field "${k}"`, 'data-model.md#provenance');
    const expected = i === 0 ? 'created' : 'revised';
    if (ev.action !== expected) fail(`${where}.action must be "${expected}"`, 'data-model.md#provenance');
    if (!isValidDateTime(ev.at)) fail(`${where}.at must be a valid UTC time with milliseconds`, 'data-model.md#lexical-rules');
    if ((ev.at as string) < lastAt) fail(`${where} is out of chronological order`, 'data-model.md#provenance');
    lastAt = ev.at as string;
    if (!isUserUri(ev.by)) fail(`${where}.by must be a UserUri such as example.com/alice`, 'data-model.md#user-uri');
    if (expected === 'created' && 'parent' in ev) fail(`${where} is a created event and must not have a parent`, 'data-model.md#provenance');
    if (expected === 'revised' && (typeof ev.parent !== 'string' || !DIGEST_RE.test(ev.parent))) fail(`${where}.parent must be a full revision digest`, 'data-model.md#provenance');
    checkEnvironment(ev.environment, where);
    const env = ev.environment as Record<string, unknown>;
    if (!env['csp.client.name'] || typeof env['csp.client.version'] !== 'string') fail(`${where}.environment needs csp.client.name and csp.client.version`, 'data-model.md#provenance');
  });

  // Preferences and csp_pref tokens.
  const prefKeys = new Set<string>();
  if ('preferences' in md) {
    if (!Array.isArray(md.preferences)) fail('preferences must be a list', 'data-model.md#preferences');
    for (const p of md.preferences) {
      if (!isPlainObject(p) || typeof p.key !== 'string' || !PREF_KEY_RE.test(p.key)) fail('each preference needs a valid key', 'data-model.md#preferences');
      if (typeof p.acquire !== 'string' || p.acquire.length < 1 || [...p.acquire].length > 512) fail('each preference needs an acquire text of 1 to 512 characters', 'data-model.md#preferences');
      if (prefKeys.has(p.key)) fail(`duplicate preference key "${p.key}"`, 'data-model.md#preferences');
      prefKeys.add(p.key);
    }
  }
  if (opts.body !== undefined) {
    for (const m of opts.body.matchAll(/\{\{csp_pref\.([^}]*)\}\}/g)) {
      if (!prefKeys.has(m[1]!)) fail(`body uses {{csp_pref.${m[1]}}} but no preference declares it`, 'data-model.md#preferences');
    }
  }

  // Evidence: file references must name a manifest-listed asset.
  if ('evidence' in md) {
    if (!Array.isArray(md.evidence) || md.evidence.length < 1) fail('evidence must be a non-empty list', 'data-model.md#evidence');
    md.evidence.forEach((ev, i) => {
      const where = `evidence[${i}]`;
      if (!isPlainObject(ev)) fail(`${where} must be a mapping`, 'data-model.md#evidence');
      for (const k of Object.keys(ev)) if (!['kind', 'at', 'by', 'references', 'summary', 'environment', 'result', 'allowed_audience'].includes(k)) fail(`${where} has unknown field "${k}"`, 'data-model.md#evidence');
      if (typeof ev.summary !== 'string' || [...ev.summary].length > 2048) fail(`${where}.summary is required (max 2048 characters)`, 'data-model.md#evidence');
      if ('at' in ev && !isValidDateTime(ev.at)) fail(`${where}.at is not a valid time`, 'data-model.md#evidence');
      if ('by' in ev && !isUserUri(ev.by)) fail(`${where}.by must be a UserUri`, 'data-model.md#evidence');
      if ('kind' in ev && !['conversation', 'agent_session', 'artifact', 'test'].includes(ev.kind as string)) fail(`${where}.kind is not a CSP evidence kind`, 'data-model.md#evidence-kinds');
      if ('result' in ev && !['success', 'failure'].includes(ev.result as string)) fail(`${where}.result must be success or failure`, 'data-model.md#evidence');
      if ('environment' in ev) checkEnvironment(ev.environment, where);
      if ('references' in ev) {
        if (!Array.isArray(ev.references) || ev.references.length < 1) fail(`${where}.references must be a non-empty list`, 'data-model.md#evidence-references');
        for (const ref of ev.references) {
          if (!isPlainObject(ref) || typeof ref.value !== 'string' || ref.value.length < 1) fail(`${where}.references entries need a value`, 'data-model.md#evidence-references');
          if (ref.type === 'file') {
            if (validatePathSyntax(ref.value) !== null || !opts.assetPaths || !opts.assetPaths.has(ref.value)) {
              fail(`${where} file reference "${ref.value}" does not name a listed supporting file`, 'data-model.md#evidence-references');
            }
          } else if (ref.type === 'url') {
            if (!/^[A-Za-z][A-Za-z0-9+.-]*:/.test(ref.value)) fail(`${where} url reference must be an absolute URL`, 'data-model.md#evidence-references');
          } else fail(`${where} reference type must be url or file`, 'data-model.md#evidence-references');
        }
      }
    });
  }

  // Effort: measurement windows must not run backwards.
  if ('effort' in md) {
    if (!isPlainObject(md.effort)) fail('effort must be a mapping', 'data-model.md#effort');
    const sources = (md.effort as Record<string, unknown>).sources;
    if (sources !== undefined) {
      if (!Array.isArray(sources)) fail('effort.sources must be a list', 'data-model.md#effort');
      for (const s of sources) {
        if (!isPlainObject(s)) fail('effort.sources entries must be mappings', 'data-model.md#effort');
        for (const k of ['window_start', 'window_end']) if (k in s && !isValidDateTime(s[k])) fail(`effort.sources ${k} is not a valid time`, 'data-model.md#effort');
        if (typeof s.window_start === 'string' && typeof s.window_end === 'string' && s.window_start > s.window_end) fail('effort window_end is before window_start', 'data-model.md#effort');
      }
    }
  }
  for (const f of ['funding', 'related_crafts']) if (f in md && !Array.isArray(md[f])) fail(`${f} must be a list`);
  if ('extensions' in md) {
    if (!isPlainObject(md.extensions)) fail('extensions must be a map');
    for (const k of Object.keys(md.extensions as object)) if (!EXT_KEY_RE.test(k)) fail(`extension key "${k}" is not a valid extension key`, 'data-model.md#extensions');
  }

  return { unknownKeys: Object.keys(md).filter((k) => !DEFINED_FIELDS.has(k)).length };
}

/** Shared path rules (data-model.md#manifests-and-paths). Returns an error message or null. */
export function validatePathSyntax(p: string): string | null {
  if (!p) return 'empty path';
  if (p.normalize('NFC') !== p) return 'path is not in Unicode NFC';
  if (Buffer.byteLength(p, 'utf8') > 1024) return 'path is over 1024 bytes';
  if (p.startsWith('/') || p.includes('\\')) return 'path must be POSIX-relative';
  for (const seg of p.split('/')) {
    if (!seg) return 'empty path segment';
    if (Buffer.byteLength(seg, 'utf8') > 255) return 'path segment is over 255 bytes';
    if (seg.startsWith('.')) return `segment "${seg}" starts with "."`;
    if (/[. ]$/.test(seg)) return `segment "${seg}" ends with a dot or space`;
    if (/[<>:"|?*\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/.test(seg)) return `segment "${seg}" has a forbidden character`;
    if (/^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(\..*)?$/i.test(seg)) return `segment "${seg}" is a Windows reserved name`;
  }
  return null;
}

/** Index entry validation (data-model.md#craft-index). */
export function validateCraftIndex(index: Record<string, unknown>, expectedId: string, storeUri: string): void {
  const r = 'data-model.md#craft-index';
  const allowed = new Set(['csp_spec', 'id', 'default_revision_digest', 'updated_at', 'deprecated', 'revisions']);
  for (const k of Object.keys(index)) if (!allowed.has(k)) fail(`craft index has unknown member "${k}"`, r);
  if (typeof index.csp_spec !== 'string') fail('craft index needs csp_spec', r);
  if (index.id !== expectedId) fail('craft index id does not match the requested craft', r);
  if (!isValidDateTime(index.updated_at)) fail('craft index updated_at is not a valid time', r);
  if (!isPlainObject(index.revisions) || Object.keys(index.revisions).length < 1) fail('craft index needs at least one revision', r);
  const revs = index.revisions as Record<string, Record<string, unknown>>;
  if (typeof index.default_revision_digest !== 'string' || !(index.default_revision_digest in revs)) fail('default_revision_digest must be a listed revision', r);
  for (const [d, pub] of Object.entries(revs)) {
    if (!DIGEST_RE.test(d)) fail(`revision key "${d}" is not a full digest`, r);
    if (!isPlainObject(pub)) fail('revision publication records must be objects', r);
    for (const k of Object.keys(pub)) if (!['published_at', 'by', 'source', 'revoked', 'deleted'].includes(k)) fail(`revision record has unknown member "${k}"`, r);
    if (!isValidDateTime(pub.published_at) || !isUserUri(pub.by)) fail('revision records need published_at and by', r);
    if (pub.revoked !== undefined) checkLifecycle(pub.revoked, `${storeUri}#${expectedId}@${d}`, true);
    if (pub.deleted !== undefined && pub.revoked !== undefined) fail('a deleted revision has no revoked record', r);
  }
  if ((revs[index.default_revision_digest as string] as Record<string, unknown>).deleted !== undefined) fail('the default revision cannot be deleted', r);
  if (index.deprecated !== undefined) checkLifecycle(index.deprecated, `${storeUri}#${expectedId}`, false);
}

function checkLifecycle(v: unknown, selfUri: string, pinned: boolean): void {
  const r = 'data-model.md#craft-index';
  if (!isPlainObject(v)) fail('lifecycle records must be objects', r);
  for (const k of Object.keys(v)) if (!['at', 'by', 'reason', 'replaced_by'].includes(k)) fail(`lifecycle record has unknown member "${k}"`, r);
  if (!isValidDateTime(v.at) || !isUserUri(v.by)) fail('lifecycle records need at and by', r);
  if (typeof v.reason !== 'string' || v.reason.length < 1 || [...v.reason].length > 2048) fail('lifecycle reason must be 1 to 2048 characters', r);
  if (v.replaced_by !== undefined) {
    const list = stringList(v.replaced_by, 'replaced_by', { min: 1 });
    for (const u of list) {
      const base = pinned ? u : u.replace(/@sha256:[0-9a-f]{64}$/, '');
      if (base === selfUri) fail('replaced_by cannot name the craft or revision it replaces', r);
    }
  }
}

/**
 * A revised revision must keep the parent's id, keep its provenance as an exact prefix and add a revised
 * event whose parent is the parent digest (data-model.md#provenance).
 */
export function checkRevisionAncestry(parent: Record<string, unknown>, child: Record<string, unknown>, parentDigest: string): void {
  const r = 'data-model.md#provenance';
  validateCraftMetadata(child);
  if (child.id !== parent.id) fail('a revision cannot change the craft id', r);
  const pp = parent.provenance as unknown[];
  const cp = child.provenance as Array<Record<string, unknown>>;
  if (!Array.isArray(pp) || cp.length <= pp.length) fail('a revision must append a revised provenance event', r);
  for (let i = 0; i < pp.length; i++) {
    if (canonicalJsonForCompare(pp[i]) !== canonicalJsonForCompare(cp[i])) fail('a revision must keep earlier provenance unchanged', r);
  }
  if (cp[pp.length]!.parent !== parentDigest) fail('the first added revised event must name the parent digest', r);
}

function canonicalJsonForCompare(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJsonForCompare).join(',')}]`;
  if (isPlainObject(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJsonForCompare(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
