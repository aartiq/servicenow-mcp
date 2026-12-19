/**
 * ServiceNow release awareness: which family an instance runs (from glide.buildtag.last), which
 * family comes next, and the known breaking or behaviour changes for the current and next family.
 *
 * The change lists come from ServiceNow's Australia and Brazil release notes (API, core platform,
 * access management, authentication, Platform Analytics, Next Experience). Keep each entry short
 * and factual; the scan-upgrade skill and get_release_info show them as checks to run.
 */
import type { ServiceNowClient } from './client.js';

/** Release families in order. Washington DC is "washingtondc" in the build tag. */
export const RELEASE_FAMILIES = [
  'quebec', 'rome', 'sandiego', 'tokyo', 'utah', 'vancouver', 'washingtondc',
  'xanadu', 'yokohama', 'zurich', 'australia', 'brazil',
] as const;

export type ReleaseFamily = (typeof RELEASE_FAMILIES)[number];

const LABELS: Record<string, string> = {
  sandiego: 'San Diego',
  washingtondc: 'Washington DC',
};

/**
 * As of 2026-12-19: Brazil is the current GA family (Patch 2, 2026-11-05, was the GA build; Patch 3
 * shipped 2026-12-08). No family is in early availability.
 */
export const CURRENT_GA_FAMILY: ReleaseFamily = 'brazil';
/** The family in early availability, if any. None as of 2026-12-19. */
export const EARLY_AVAILABILITY_FAMILY: ReleaseFamily | undefined = undefined;

/**
 * The next family after the newest one we know, when it is only planned. The name and timing come
 * from third-party release calendars only, so it is shown as planned and unconfirmed, never as a target.
 */
export const PLANNED_NEXT_FAMILY = {
  family: 'canada',
  label: 'Canada',
  status: 'planned' as const,
  note: 'Planned for the first half of 2027 according to third-party release calendars. Not confirmed by ServiceNow, and no early availability yet.',
};

export interface ReleaseChange {
  area: string;
  change: string;
  /** What to look for on the instance before or after upgrading. */
  check: string;
  /** Set when the change arrives with a patch of the family rather than its first GA build. */
  patch?: number;
  /** Release date of that patch (YYYY-MM-DD). */
  patch_released?: string;
}

/** Known changes that can break or change behaviour when an instance moves INTO the family. */
export const KNOWN_RELEASE_CHANGES: Partial<Record<ReleaseFamily, ReleaseChange[]>> = {
  australia: [
    { area: 'REST API', change: 'POST /now/attachment/file returns 403 (not 401) when an ACL denies the upload', check: 'Integrations that treat 401 as "re-authenticate" and anything else as fatal' },
    { area: 'Scripting', change: 'GlideElementDynamicAttribute is removed', check: 'Scripts that reference GlideElementDynamicAttribute' },
    { area: 'Forms', change: 'g_form.setValue and clearValue do nothing on strict read-only fields', check: 'Client scripts and UI policies that set values on fields marked read-only' },
    { area: 'Party Management and Service Order', change: 'Some field names were renamed', check: 'Scripts, reports and integrations that read Party Management or Service Order fields' },
    { area: 'UI', change: 'UI11 and UI15 are deprecated; Core UI homepages are legacy', check: 'Users and homepages still on UI15 or UI11' },
    { area: 'Analytics', change: 'Legacy Performance Analytics (Core UI) dashboards are no longer supported; new Core UI content creation ends with 2027', check: 'pa_dashboards still in use and not yet moved to Platform Analytics (par_dashboard)' },
  ],
  brazil: [
    { area: 'Scripting', change: 'GlideRecord.getRefRecord() enforces cross-scope access rules', check: 'Scoped scripts that call getRefRecord() on records from other scopes' },
    { area: 'Scripting', change: 'glide.sys.fencing.restricted_caller_access.invalidation_mode defaults to SCRIPT_ENGINE from Patch 2', check: 'Restricted caller access records and cross-scope calls that relied on the old invalidation' },
    { area: 'UI', change: 'TinyMCE is upgraded to 8.3', check: 'HTML field customisations, TinyMCE plugins and toolbar properties' },
    { area: 'Authentication', change: 'Basic auth is being restricted through an allowlist (tracking and enforce modes) ahead of deprecation', check: 'Integration users that call the API with Basic auth and lack snc_basic_auth_api_access or web service access only' },
    { area: 'Access control', change: 'ACLs that reference a role that does not exist deny everyone (glide.security.acl_with_invalid_roles_strict_deny)', check: 'sys_security_acl_role rows whose role is missing' },
    { area: 'AI', change: 'Access is deny-by-default for AI agent, agentic workflow, Now Assist skill, flow and flow action records', check: 'AI agents, workflows, skills and flows without an execute ACL for the people who use them' },
    // Brazil Patch 3 (2026-12-08) behaviour changes.
    { area: 'Performance', change: 'glide.query_cache.enabled now defaults to false', check: 'Instances that relied on the query cache; compare transaction times before and after the patch', patch: 3, patch_released: '2026-12-08' },
    { area: 'Instance Scan', change: 'All eight Access Auditor Suite scan checks are switched off instance-wide', check: 'Access Auditor checks you run on a schedule or in a pipeline; turn back on the ones you need', patch: 3, patch_released: '2026-12-08' },
    { area: 'Service Catalog', change: 'Catalog reference variables whose value is not a valid sys_id are discarded during the upgrade, with no way back', check: 'Reference variables (and their stored answers) that hold names or other text instead of a sys_id; export them before the upgrade', patch: 3, patch_released: '2026-12-08' },
    { area: 'GraphQL', change: 'New property glide.graphql.require_snc_internal', check: 'Custom GraphQL schemas called by users without the snc_internal role', patch: 3, patch_released: '2026-12-08' },
    { area: 'Developer sandboxes', change: 'Developer sandboxes now survive upgrades', check: 'Sandbox clean-up routines that expected the upgrade to remove sandboxes', patch: 3, patch_released: '2026-12-08' },
  ],
};

// ─── Security advisories ────────────────────────────────────────────────────

/** One build range that a vendor advisory lists as fixed. */
export interface FixedBuild {
  family: ReleaseFamily;
  patch: number;
  /** Patch letter, e.g. "c" in "Patch 5c". Empty for the base patch. Undefined matches any letter. */
  letter?: string;
  /** Minimum hotfix week ("W46 and later"). Undefined means any build of that patch. */
  min_week?: number;
}

export interface SecurityAdvisory {
  id: string;
  kb: string;
  title: string;
  cvss: number;
  cvss_version: string;
  published: string;
  exploitation: string[];
  kev: string;
  fixed_builds: FixedBuild[];
  /** Plain-text list of the fixed builds, as the sources give them. */
  fixed_text: string;
  source_note: string;
  sources: string[];
}

/**
 * Advisories NowAIKit checks the build tag against. The fixed-build lists come from secondary write-ups
 * of the vendor KB (the KB itself needs a ServiceNow login), so a match is reported as "listed as fixed"
 * and anything else as "check the KB", never as a verdict that the instance is vulnerable.
 */
export const SECURITY_ADVISORIES: SecurityAdvisory[] = [
  {
    id: 'CVE-2026-138442',
    kb: 'KB3241765',
    title: 'Unauthenticated sandbox escape in the ServiceNow AI Platform',
    cvss: 9.3,
    cvss_version: '4.0',
    published: '2026-12-17',
    exploitation: [
      'The CVE record says ServiceNow detected limited exploitation before remediation.',
      'KB3241765, as quoted by secondary reports, says ServiceNow did not identify evidence of malicious exploitation.',
    ],
    kev: 'Not in the CISA KEV catalog as of 2026-12-18.',
    fixed_builds: [
      { family: 'zurich', patch: 12, letter: '', min_week: 46 },
      { family: 'zurich', patch: 12, letter: 'm', min_week: 46 },
      { family: 'zurich', patch: 12, letter: 'a', min_week: 46 },
      { family: 'zurich', patch: 13, letter: '', min_week: 46 },
      { family: 'australia', patch: 5, letter: 'a', min_week: 46 },
      { family: 'australia', patch: 5, letter: 'b', min_week: 46 },
      { family: 'australia', patch: 5, letter: 'c' },
      { family: 'australia', patch: 6, letter: '', min_week: 46 },
      { family: 'australia', patch: 6, letter: 'm', min_week: 46 },
      { family: 'australia', patch: 7, letter: '', min_week: 46 },
      { family: 'australia', patch: 8, letter: '', min_week: 46 },
      { family: 'australia', patch: 9, letter: '' },
      { family: 'brazil', patch: 2, letter: '', min_week: 46 },
      { family: 'brazil', patch: 2, letter: 'm' },
    ],
    fixed_text: 'Zurich Patch 12, 12m, 12a and 13 (W46 and later); Australia Patch 5a and 5b (W46 and later), 5c, 6, 6m, 7 and 8 (W46 and later), 9; Brazil Patch 2 (W46 and later), 2m.',
    source_note: 'The fixed-build list comes from secondary write-ups of KB3241765, which needs a ServiceNow login. Confirm your build in the KB.',
    sources: [
      'https://www.rescana.com/post/servicenow-ai-platform-cve-2026-138442-unauthenticated-sandbox-escape-can-let-attackers-run-code-apply-updates-now',
      'https://labs.cloudsecurityalliance.org/research/csa-research-note-servicenow-cve-2026-138442-sandbox-escape/',
    ],
  },
];

export type AdvisoryStatus = 'listed_fixed' | 'newer_than_listed' | 'check_kb' | 'unknown_build';

export interface AdvisoryCheck {
  id: string;
  kb: string;
  title: string;
  cvss: number;
  status: AdvisoryStatus;
  /** One line to show the user. Never says "vulnerable": the list is from secondary sources. */
  summary: string;
  fixed_builds: string;
  exploitation: string[];
  kev: string;
  source_note: string;
  sources: string[];
}

function buildLabel(b: ParsedBuildTag): string {
  if (!b.family) return b.raw || 'unknown build';
  return `${b.family_label} Patch ${b.patch ?? 0}${b.patch_letter ?? ''}${b.week !== undefined ? ` W${b.week}` : ''}`;
}

/** Check one build tag against one advisory's fixed-build list. */
export function checkAdvisory(buildTag: string, advisory: SecurityAdvisory): AdvisoryCheck {
  const b = parseBuildTag(buildTag);
  const base = {
    id: advisory.id, kb: advisory.kb, title: advisory.title, cvss: advisory.cvss,
    fixed_builds: advisory.fixed_text, exploitation: advisory.exploitation, kev: advisory.kev,
    source_note: advisory.source_note, sources: advisory.sources,
  };
  const name = `${advisory.id} (CVSS ${advisory.cvss})`;
  if (!b.family) {
    return { ...base, status: 'unknown_build', summary: `Could not read the build, so ${name} was not checked. Check ${advisory.kb}.` };
  }
  const letter = b.patch_letter ?? '';
  const listed = advisory.fixed_builds.some((f) => f.family === b.family && f.patch === b.patch
    && (f.letter === undefined || f.letter === letter)
    && (f.min_week === undefined || (b.week !== undefined && b.week >= f.min_week)));
  if (listed) {
    return { ...base, status: 'listed_fixed', summary: `${buildLabel(b)} is on the fixed-build list for ${name}, per secondary sources for ${advisory.kb}.` };
  }
  const list = RELEASE_FAMILIES as readonly string[];
  const fams = advisory.fixed_builds.map((f) => list.indexOf(f.family));
  const fi = list.indexOf(b.family);
  const sameFamily = advisory.fixed_builds.filter((f) => f.family === b.family);
  const newer = fi > Math.max(...fams)
    || (sameFamily.length > 0 && (b.patch ?? 0) > Math.max(...sameFamily.map((f) => f.patch)));
  if (newer) {
    return { ...base, status: 'newer_than_listed', summary: `${buildLabel(b)} is newer than every build listed as fixed for ${name}. It is probably fixed, but confirm in ${advisory.kb}.` };
  }
  return { ...base, status: 'check_kb', summary: `${buildLabel(b)} is not on the fixed-build list we know of for ${name}. Check ${advisory.kb} for your exact build and apply the fix if it is affected.` };
}

/** Check a build tag against every known advisory. */
export function checkAdvisories(buildTag: string): AdvisoryCheck[] {
  return SECURITY_ADVISORIES.map((a) => checkAdvisory(buildTag, a));
}

export interface ParsedBuildTag {
  raw: string;
  family?: ReleaseFamily;
  family_label?: string;
  build_date?: string;
  patch?: number;
  /** Patch letter, e.g. "c" for "patch5c". Absent for the base patch. */
  patch_letter?: string;
  /** Hotfix week, e.g. 51 for "w51". */
  week?: number;
  hotfix?: number;
}

export function familyLabel(family: string): string {
  return LABELS[family] ?? family.charAt(0).toUpperCase() + family.slice(1);
}

/**
 * Parse build tags: "glide-australia-02-11-2026__patch5-hotfix1" and the newer weekly form
 * "glide-australia-02-11-2026__patch5cw51-12-11-2026" (Patch 5c, week 51 build).
 */
export function parseBuildTag(tag: string | undefined | null): ParsedBuildTag {
  const raw = String(tag ?? '').trim();
  const out: ParsedBuildTag = { raw };
  const m = /^glide-([a-z]+)-(\d{2}-\d{2}-\d{4})(?:__patch(\d+))?(?:-hotfix(\d+))?/i.exec(raw);
  if (!m) return out;
  const pm = /__patch\d+(?:([a-z])(?!\d))?(?:w(\d+))?/i.exec(raw);
  if (pm?.[1]) out.patch_letter = pm[1].toLowerCase();
  if (pm?.[2]) out.week = Number(pm[2]);
  const fam = m[1]!.toLowerCase();
  if ((RELEASE_FAMILIES as readonly string[]).includes(fam)) {
    out.family = fam as ReleaseFamily;
    out.family_label = familyLabel(fam);
  }
  out.build_date = m[2];
  out.patch = m[3] !== undefined ? Number(m[3]) : 0;
  if (m[4] !== undefined) out.hotfix = Number(m[4]);
  return out;
}

/** The family after `family`, or undefined when it is the newest one we know. */
export function nextFamily(family: string | undefined): ReleaseFamily | undefined {
  if (!family) return undefined;
  const i = (RELEASE_FAMILIES as readonly string[]).indexOf(family.toLowerCase());
  if (i < 0 || i >= RELEASE_FAMILIES.length - 1) return undefined;
  return RELEASE_FAMILIES[i + 1];
}

/** Normalise a user-supplied release name ("Washington DC", "brazil") to a family key. */
export function normaliseFamily(name: string | undefined): ReleaseFamily | undefined {
  if (!name) return undefined;
  const k = name.toLowerCase().replace(/[^a-z]/g, '');
  return (RELEASE_FAMILIES as readonly string[]).includes(k) ? (k as ReleaseFamily) : undefined;
}

/** Families an upgrade from `from` to `to` passes through (exclusive of from, inclusive of to). */
export function familiesBetween(from: string | undefined, to: string | undefined): ReleaseFamily[] {
  const list = RELEASE_FAMILIES as readonly string[];
  const a = from ? list.indexOf(from) : -1;
  const b = to ? list.indexOf(to) : -1;
  if (b < 0 || b <= a) return [];
  return list.slice(a + 1, b + 1) as ReleaseFamily[];
}

export interface ReleaseContext {
  build_tag: string;
  current: { family?: string; label?: string; patch?: number; patch_letter?: string; week?: number; hotfix?: number; build_date?: string };
  target?: { family: string; label: string; status: 'ga' | 'early_availability' | 'past' };
  ga_family: string;
  /** The family in early availability, or null when there is none. */
  early_availability_family: string | null;
  /** The next family when it is only planned and unconfirmed. */
  planned_next_family?: typeof PLANNED_NEXT_FAMILY;
  changes_to_check: Array<ReleaseChange & { release: string }>;
  /** Known security advisories checked against this build tag. */
  security_advisories: AdvisoryCheck[];
  note?: string;
}

/** Build the release context for a build tag and an optional target family (default: the next one). */
export function releaseContext(buildTag: string, target?: string): ReleaseContext {
  const parsed = parseBuildTag(buildTag);
  const explicit = normaliseFamily(target);
  const tgt = explicit ?? nextFamily(parsed.family);
  const list = RELEASE_FAMILIES as readonly string[];
  const status = (f: string): 'ga' | 'early_availability' | 'past' =>
    f === EARLY_AVAILABILITY_FAMILY ? 'early_availability' : list.indexOf(f) <= list.indexOf(CURRENT_GA_FAMILY) ? (f === CURRENT_GA_FAMILY ? 'ga' : 'past') : 'early_availability';
  const changes: Array<ReleaseChange & { release: string }> = [];
  // Patch-level changes still ahead in the family the instance already runs.
  if (parsed.family && (!tgt || list.indexOf(tgt) >= list.indexOf(parsed.family))) {
    for (const c of KNOWN_RELEASE_CHANGES[parsed.family] ?? []) {
      if (c.patch !== undefined && c.patch > (parsed.patch ?? 0)) changes.push({ release: familyLabel(parsed.family), ...c });
    }
  }
  for (const f of familiesBetween(parsed.family, tgt)) {
    for (const c of KNOWN_RELEASE_CHANGES[f] ?? []) changes.push({ release: familyLabel(f), ...c });
  }
  const ctx: ReleaseContext = {
    build_tag: parsed.raw,
    current: { family: parsed.family, label: parsed.family_label, patch: parsed.patch, hotfix: parsed.hotfix, build_date: parsed.build_date },
    ga_family: familyLabel(CURRENT_GA_FAMILY),
    early_availability_family: EARLY_AVAILABILITY_FAMILY ? familyLabel(EARLY_AVAILABILITY_FAMILY) : null,
    changes_to_check: changes,
    security_advisories: checkAdvisories(parsed.raw),
  };
  if (parsed.patch_letter) ctx.current.patch_letter = parsed.patch_letter;
  if (parsed.week !== undefined) ctx.current.week = parsed.week;
  if (tgt) ctx.target = { family: tgt, label: familyLabel(tgt), status: status(tgt) };
  if (!tgt || tgt === RELEASE_FAMILIES[RELEASE_FAMILIES.length - 1]) ctx.planned_next_family = PLANNED_NEXT_FAMILY;
  if (!parsed.family) ctx.note = 'The build tag was not recognised, so the current family is unknown.';
  else if (!tgt) ctx.note = `${parsed.family_label} is the newest family NowAIKit knows about. ${PLANNED_NEXT_FAMILY.label} is planned next (unconfirmed). Check ServiceNow's release notes for anything newer.`;
  else if (target && !explicit) ctx.note = `Unknown target release "${target}". Using the next family instead.`;
  return ctx;
}

/** Read glide.buildtag.last (and glide.war as a fallback) from the instance. */
export async function readBuildTag(client: ServiceNowClient): Promise<string> {
  const r = await client.queryRecords({
    table: 'sys_properties',
    query: 'nameINglide.buildtag.last,glide.buildtag,glide.war',
    fields: 'name,value',
    limit: 5,
  });
  const by = new Map((r.records as any[]).map((p) => [String(p.name), String(p.value ?? '')]));
  return by.get('glide.buildtag.last') || by.get('glide.buildtag') || by.get('glide.war') || '';
}
