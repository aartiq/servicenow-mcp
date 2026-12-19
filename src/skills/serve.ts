/**
 * Skills over MCP: serve the NowAIKit skill folders (skills/<name>/SKILL.md and their files) through
 * the `io.modelcontextprotocol/skills` extension (SEP-2640).
 *
 * Wire format (protocol revision 2026-07-28):
 * - `server/discover` declares `capabilities.extensions["io.modelcontextprotocol/skills"]` next to
 *   `capabilities.resources`. Clients that do not know the extension ignore it, and clients only send
 *   `skills/list` and `skills/get` after seeing it, so it is on by default. NOWAIKIT_MCP_SKILLS=false
 *   turns it off. 2025-era initialize results never name it (see TaskAwareServer.getCapabilities).
 * - `skills/list` returns every skill entry: the SKILL.md URI, its frontmatter, and a manifest of
 *   every file with a sha256 digest and byte size.
 * - `skills/get` returns one entry by URI. An unknown URI is -32602 (invalid params).
 * - `resources/read` on a `skill://<name>/<path>` URI returns that file's bytes.
 *
 * The catalog is read from disk once and kept, so the digests always match the bytes served.
 * NOWAIKIT_SKILLS_DIR serves a different folder of skills instead of the bundled one.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as z from 'zod';
import { ProtocolError, ProtocolErrorCode, type Server, type ServerCapabilities } from '@modelcontextprotocol/server';
import { logger } from '../utils/logging.js';

export const SKILLS_EXTENSION = 'io.modelcontextprotocol/skills';
export const SKILL_URI_PREFIX = 'skill://';

/** Limits from the Claude connector docs and the extension spec. */
const MAX_SKILLS = 100;
const MAX_FILES_PER_SKILL = 512;
const MAX_SKILL_BYTES = 16 * 1024 * 1024;
const MAX_SKILL_MD_BYTES = 1024 * 1024;
const MAX_LIST_BYTES = 512 * 1024;
const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const RESERVED_NAMES = new Set(['anthropic-skills']);
/** Path segments the scanned-skill rules accept: letters, digits, ".", "-" and "_". */
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
/** Skill content is static, so clients may cache it. */
export const SKILL_TTL_MS = 300_000;

export interface SkillResource { uri: string; digest: string; size: number }
export interface SkillEntry { uri: string; frontmatter: Record<string, string>; resources: SkillResource[] }

interface SkillFile { uri: string; path: string; mimeType: string; bytes: Buffer }
interface Catalog { entries: SkillEntry[]; files: Map<string, SkillFile>; dir: string | null; skipped: string[] }

/** On unless NOWAIKIT_MCP_SKILLS is false, 0, off or no. */
export function skillsEnabled(): boolean {
  const v = (process.env.NOWAIKIT_MCP_SKILLS ?? '').trim().toLowerCase();
  return !['false', '0', 'off', 'no'].includes(v);
}

/** The bundled skills folder: <package root>/skills, next to dist/. */
export function defaultSkillsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '..', '..', 'skills');
}

/**
 * Parse SKILL.md frontmatter. Only flat `key: value` lines are accepted (optionally quoted), which is
 * what the bundled skills use, so the parsed object is exactly what a YAML parser would return.
 * Returns null for anything else, and the skill is skipped rather than served with a mismatch.
 */
export function parseFrontmatter(text: string): Record<string, string> | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!m) return null;
  const out: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const kv = /^([A-Za-z0-9_-]+):[ \t]+(.+?)\s*$/.exec(line);
    if (!kv) return null;
    let value = kv[2]!;
    if (/^".*"$/.test(value)) {
      try { value = JSON.parse(value) as string; } catch { return null; }
    } else if (/^'.*'$/.test(value)) {
      value = value.slice(1, -1).replace(/''/g, "'");
    } else if (/^[[{&*!|>%@`]/.test(value) || /: |\s#/.test(value)) {
      // Flow collections, anchors, block scalars, or a value YAML would read differently.
      return null;
    } else if (/^(true|false|yes|no|on|off|null|~|[-+]?\d[\d_.:eE+-]*)$/i.test(value)) {
      // YAML would retype these. Quote them in SKILL.md to serve them.
      return null;
    }
    out[kv[1]!] = value;
  }
  return out;
}

const mimeFor = (path: string): string =>
  path.endsWith('.md') ? 'text/markdown'
    : path.endsWith('.json') ? 'application/json'
      : path.endsWith('.txt') ? 'text/plain'
        : path.endsWith('.csv') ? 'text/csv'
          : path.endsWith('.yaml') || path.endsWith('.yml') ? 'application/yaml'
            : 'application/octet-stream';

/** Every file in a skill folder, skipping dotfiles, in a stable order. */
function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith('.')) continue;
      const full = join(dir, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) out.push(full);
    }
  };
  walk(root);
  return out;
}

/** Build the catalog from a folder of skill folders. Invalid skills are skipped and named in `skipped`. */
export function buildCatalog(dir: string | null): Catalog {
  const catalog: Catalog = { entries: [], files: new Map(), dir, skipped: [] };
  if (!dir || !existsSync(dir)) return catalog;
  let listBytes = 0;
  for (const name of readdirSync(dir).sort()) {
    const root = join(dir, name);
    if (name.startsWith('.') || !statSync(root).isDirectory()) continue;
    const skillMd = join(root, 'SKILL.md');
    if (!existsSync(skillMd)) continue;
    const skip = (why: string) => { catalog.skipped.push(`${name}: ${why}`); };
    if (catalog.entries.length >= MAX_SKILLS) { skip(`more than ${MAX_SKILLS} skills`); continue; }
    if (!NAME_RE.test(name) || name.length > 64 || RESERVED_NAMES.has(name)) { skip('folder name is not a valid skill name'); continue; }
    const mdBytes = readFileSync(skillMd);
    if (mdBytes.length > MAX_SKILL_MD_BYTES) { skip('SKILL.md is larger than 1 MB'); continue; }
    const frontmatter = parseFrontmatter(mdBytes.toString('utf8'));
    if (!frontmatter) { skip('SKILL.md frontmatter is not flat key: value text'); continue; }
    if (frontmatter.name !== name) { skip(`frontmatter name "${frontmatter.name ?? ''}" does not match the folder`); continue; }
    if (!frontmatter.description) { skip('frontmatter has no description'); continue; }
    const paths = listFiles(root);
    if (paths.length > MAX_FILES_PER_SKILL) { skip(`more than ${MAX_FILES_PER_SKILL} files`); continue; }
    const files: SkillFile[] = [];
    let total = 0;
    let bad = '';
    for (const p of paths) {
      const rel = relative(root, p).split(sep);
      if (rel.length > 9 || !rel.every((s) => SEGMENT_RE.test(s))) { bad = `unsupported file path ${rel.join('/')}`; break; }
      const bytes = p === skillMd ? mdBytes : readFileSync(p);
      total += bytes.length;
      files.push({ uri: `${SKILL_URI_PREFIX}${name}/${rel.join('/')}`, path: p, mimeType: mimeFor(p), bytes });
    }
    if (bad) { skip(bad); continue; }
    if (total > MAX_SKILL_BYTES) { skip('larger than 16 MiB'); continue; }
    // SKILL.md first, then the supporting files.
    files.sort((a, b) => (a.path === skillMd ? -1 : b.path === skillMd ? 1 : a.uri.localeCompare(b.uri)));
    const entry: SkillEntry = {
      uri: `${SKILL_URI_PREFIX}${name}/SKILL.md`,
      frontmatter,
      resources: files.map((f) => ({ uri: f.uri, digest: `sha256:${createHash('sha256').update(f.bytes).digest('hex')}`, size: f.bytes.length })),
    };
    const entryBytes = Buffer.byteLength(JSON.stringify(entry));
    if (listBytes + entryBytes > MAX_LIST_BYTES) { skip('the skill list would pass 512 KiB'); continue; }
    listBytes += entryBytes;
    catalog.entries.push(entry);
    for (const f of files) catalog.files.set(f.uri, f);
  }
  return catalog;
}

let cached: Catalog | undefined;

/** The served catalog, read once per process. */
export function skillCatalog(): Catalog {
  if (!cached) {
    const dir = process.env.NOWAIKIT_SKILLS_DIR ? resolve(process.env.NOWAIKIT_SKILLS_DIR) : defaultSkillsDir();
    cached = buildCatalog(dir);
    for (const s of cached.skipped) logger.warn(`[skills] Not served: ${s}`);
  }
  return cached;
}

/** For tests: forget the cached catalog. */
export function resetSkillCatalog(): void {
  cached = undefined;
}

export const isSkillUri = (uri: string): boolean => typeof uri === 'string' && uri.startsWith(SKILL_URI_PREFIX);

const cacheFields = { ttlMs: SKILL_TTL_MS, cacheScope: 'public' as const };

export function listSkillsResult() {
  return { resultType: 'complete' as const, skills: skillCatalog().entries, ...cacheFields };
}

/** The entry for a SKILL.md URI, or undefined. */
export function getSkillEntry(uri: string): SkillEntry | undefined {
  return skillCatalog().entries.find((e) => e.uri === uri);
}

export function getSkillResult(uri: string) {
  const skill = getSkillEntry(uri);
  return skill ? { resultType: 'complete' as const, skill, ...cacheFields } : undefined;
}

/** resources/read for a skill file, or undefined when the URI is not a served file. */
export function readSkillResource(uri: string) {
  const file = skillCatalog().files.get(uri);
  if (!file) return undefined;
  const text = file.mimeType === 'application/octet-stream' ? undefined : file.bytes.toString('utf8');
  return {
    resultType: 'complete' as const,
    contents: [text !== undefined ? { uri, mimeType: file.mimeType, text } : { uri, mimeType: file.mimeType, blob: file.bytes.toString('base64') }],
    ...cacheFields,
  };
}

// ─── MCP handlers ───────────────────────────────────────────────────────────

const ListParams = z.object({ cursor: z.string().optional() }).passthrough();
const GetParams = z.object({ uri: z.string() }).passthrough();

function unknownSkill(uri: string): ProtocolError {
  return new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown skill: ${uri}`);
}

/** Capabilities to merge into the server's when skills are on. */
export function skillCapabilities(): ServerCapabilities {
  return skillsEnabled() ? { extensions: { [SKILLS_EXTENSION]: {} } } : {};
}

/**
 * skills/list and skills/get. Answered whatever the request's own client capabilities say, as the
 * Claude connector docs ask. Not registered at all when NOWAIKIT_MCP_SKILLS=false.
 */
export function registerSkillHandlers(server: Server): void {
  if (!skillsEnabled()) return;
  // The whole catalog fits one page (at most 100 skills and 512 KiB), so there is never a nextCursor.
  server.setRequestHandler('skills/list', { params: ListParams }, async () => listSkillsResult());
  server.setRequestHandler('skills/get', { params: GetParams }, async (params) => {
    const r = getSkillResult(params.uri);
    if (!r) throw unknownSkill(params.uri);
    return r;
  });
}

/** resources/read for skill:// URIs: the file, or invalid params for an unknown one. */
export function readSkillResourceOrThrow(uri: string) {
  const r = skillsEnabled() ? readSkillResource(uri) : undefined;
  if (!r) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown skill resource: ${uri}`);
  return r;
}
