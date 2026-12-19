/**
 * natural_language_search: turn a plain-language request into a table and an encoded query.
 *
 * This is keyword parsing, not a language model: it picks the table from the nouns in the request
 * (incidents, changes, knowledge articles, users, ...), recognises a few common filters (open,
 * closed, priority, "assigned to me", "today", "last 7 days") and matches the remaining words
 * against the table's text fields. The interpreted table and query are returned with the results,
 * so the caller can see exactly what was searched and refine it with query_records.
 */
import { qv } from '../utils/query.js';
import { ServiceNowError } from '../utils/errors.js';

interface TableRule { pattern: RegExp; table: string; text: string[]; task: boolean; extra?: string; label: string }

/** First match wins, so the more specific nouns come first. */
const TABLES: TableRule[] = [
  { pattern: /\b(security incidents?)\b/i, table: 'sn_si_incident', text: ['short_description', 'description'], task: true, label: 'security incidents' },
  { pattern: /\b(change requests?|changes?|chgs?|rfcs?)\b/i, table: 'change_request', text: ['short_description', 'description'], task: true, label: 'change requests' },
  { pattern: /\b(problems?|prbs?)\b/i, table: 'problem', text: ['short_description', 'description'], task: true, label: 'problems' },
  { pattern: /\b(requested items?|request items?|ritms?)\b/i, table: 'sc_req_item', text: ['short_description', 'description'], task: true, label: 'requested items' },
  { pattern: /\b(catalog tasks?|sctasks?)\b/i, table: 'sc_task', text: ['short_description', 'description'], task: true, label: 'catalog tasks' },
  { pattern: /\b(knowledge articles?|knowledge|kb articles?|kbs?|articles?)\b/i, table: 'kb_knowledge', text: ['short_description', 'text'], task: false, extra: 'workflow_state=published', label: 'knowledge articles' },
  { pattern: /\b(catalog items?)\b/i, table: 'sc_cat_item', text: ['name', 'short_description'], task: false, extra: 'active=true', label: 'catalog items' },
  { pattern: /\b(hr cases?)\b/i, table: 'sn_hr_core_case', text: ['short_description', 'description'], task: true, label: 'HR cases' },
  { pattern: /\b(cases?)\b/i, table: 'sn_customerservice_case', text: ['short_description', 'description'], task: true, label: 'customer service cases' },
  { pattern: /\b(groups?|teams?)\b/i, table: 'sys_user_group', text: ['name', 'description'], task: false, label: 'groups' },
  { pattern: /\b(users?|people|persons?|employees?)\b/i, table: 'sys_user', text: ['name', 'user_name', 'email'], task: false, label: 'users' },
  { pattern: /\b(configuration items?|cis?|servers?|hosts?|devices?)\b/i, table: 'cmdb_ci', text: ['name', 'short_description'], task: false, label: 'configuration items' },
  { pattern: /\b(requests?|reqs?)\b/i, table: 'sc_request', text: ['short_description', 'description'], task: true, label: 'requests' },
  { pattern: /\b(incidents?|incs?|outages?|tickets?)\b/i, table: 'incident', text: ['short_description', 'description'], task: true, label: 'incidents' },
  { pattern: /\b(tasks?)\b/i, table: 'task', text: ['short_description', 'description'], task: true, label: 'tasks' },
];
const DEFAULT_TABLE = TABLES.find((t) => t.table === 'incident')!;

/** What may follow a table noun that opens the request ("incidents about ...", "users named ..."). */
const SUBJECT_FOLLOWS = /^\s*(?:$|(?:about|with|for|named|called|on|in|from|assigned|unassigned|where|that|which|whose|matching|containing|mentioning|related|regarding|created|updated|opened|closed|resolved|today|yesterday|this|last|past|priority|p[1-5])\b)/i;

/** Words that may come before the table noun: verbs, determiners and the filters parsed below. */
const LEAD = /^(?:\s*(?:show|find|list|get|give|search|look|for|me|us|all|the|any|my|our|open|active|unresolved|outstanding|ongoing|closed|resolved|completed|inactive|disabled|unassigned|critical|recent|latest|new|p[1-5]|priority\s*[1-5]|high|low)\b)*\s*/i;

const STOP = new Set([
  'a', 'an', 'the', 'all', 'any', 'me', 'my', 'show', 'find', 'list', 'get', 'give', 'search', 'look', 'for', 'of', 'in', 'on', 'at', 'to',
  'from', 'with', 'about', 'that', 'which', 'who', 'where', 'what', 'are', 'is', 'was', 'were', 'have', 'has', 'and', 'or', 'by', 'related',
  'mention', 'mentions', 'mentioning', 'containing', 'contains', 'contain', 'regarding', 'please', 'can', 'you', 'i', 'need', 'want', 'do', 'we',
  'there', 'their', 'this', 'these', 'those', 'it', 'its', 'as', 'be', 'been', 'not', 'issue', 'issues', 'record', 'records',
]);

export interface NlInterpretation {
  table: string;
  table_label: string;
  query: string;
  keywords: string[];
  filters: string[];
}

/** Parse a plain-language request. Throws when nothing searchable is left. */
export function interpretSearch(input: string): NlInterpretation {
  let text = String(input ?? '').trim();
  if (!text) throw new ServiceNowError('query is required: describe what to look for, for example "open incidents about email".', 'INVALID_REQUEST');
  if (text.length > 500) throw new ServiceNowError('query is too long for a keyword search (500 characters at most).', 'INVALID_REQUEST');

  const conditions: string[] = [];
  const filters: string[] = [];
  const take = (re: RegExp): RegExpExecArray | null => {
    const m = re.exec(text);
    if (m) text = (text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length)).trim();
    return m;
  };

  // Quoted phrases are matched whole.
  const phrases: string[] = [];
  text = text.replace(/"([^"]{2,80})"|'([^']{2,80})'/g, (_m, a, b) => { phrases.push(String(a ?? b).trim()); return ' '; });

  // A table noun only counts when it is what the request asks for ("open incidents about ...",
  // "list users named ..."), not when it is one of the words to look for ("email server down",
  // "users cannot log in"). So it must lead the request, after any verbs and filters.
  const lead = LEAD.exec(text)?.[0].length ?? 0;
  let rule = DEFAULT_TABLE;
  for (const candidate of TABLES) {
    const m = candidate.pattern.exec(text);
    if (!m || m.index > lead) continue;
    // With nothing in front of it, the noun must read as a subject: followed by a connector or the end.
    const rest = text.slice(m.index + m[0].length);
    if (lead === 0 && !SUBJECT_FOLLOWS.test(rest)) continue;
    rule = candidate;
    text = (text.slice(0, m.index) + ' ' + rest).trim();
    break;
  }
  if (rule.extra) conditions.push(rule.extra);

  if (rule.task) {
    const priority = take(/\b(?:p|priority\s*)([1-5])\b/i);
    if (priority) { conditions.push(`priority=${priority[1]}`); filters.push(`priority ${priority[1]}`); }
    else if (take(/\bcritical\b/i)) { conditions.push('priority=1'); filters.push('priority 1 (critical)'); }

    if (take(/\b(open|active|unresolved|outstanding|ongoing)\b/i)) { conditions.push('active=true'); filters.push('open'); }
    else if (take(/\b(closed|resolved|completed|inactive)\b/i)) { conditions.push('active=false'); filters.push('closed'); }

    if (take(/\bassigned to me\b|\bmine\b|\bmy (?:open |active )?(?:queue|work)\b/i)) { conditions.push('assigned_to=javascript:gs.getUserID()'); filters.push('assigned to me'); }
    else if (take(/\bunassigned\b/i)) { conditions.push('assigned_toISEMPTY'); filters.push('unassigned'); }
  } else if (rule.table === 'sys_user' || rule.table === 'sys_user_group') {
    if (take(/\b(active)\b/i)) { conditions.push('active=true'); filters.push('active'); }
    else if (take(/\b(inactive|disabled)\b/i)) { conditions.push('active=false'); filters.push('inactive'); }
  }

  const lastN = take(/\b(?:in |over |during |from )?(?:the )?(?:last|past) (\d{1,3}) (day|week|month)s?\b/i);
  if (lastN) {
    const days = Number(lastN[1]) * (lastN[2].toLowerCase() === 'week' ? 7 : lastN[2].toLowerCase() === 'month' ? 30 : 1);
    conditions.push(`sys_created_on>=javascript:gs.daysAgoStart(${Math.min(days, 3650)})`);
    filters.push(`created in the last ${days} day(s)`);
  } else if (take(/\btoday\b/i)) { conditions.push('sys_created_on>=javascript:gs.beginningOfToday()'); filters.push('created today'); }
  else if (take(/\byesterday\b/i)) { conditions.push('sys_created_on>=javascript:gs.daysAgoStart(1)^sys_created_on<javascript:gs.beginningOfToday()'); filters.push('created yesterday'); }
  else if (take(/\bthis week\b/i)) { conditions.push('sys_created_on>=javascript:gs.beginningOfThisWeek()'); filters.push('created this week'); }
  else if (take(/\bthis month\b/i)) { conditions.push('sys_created_on>=javascript:gs.beginningOfThisMonth()'); filters.push('created this month'); }

  const words = text
    .split(/[^\p{L}\p{N}._@-]+/u)
    .map((w) => w.replace(/^[._-]+|[._-]+$/g, ''))
    .filter((w) => w.length > 1 && !STOP.has(w.toLowerCase()));
  const keywords = [...new Set([...phrases, ...words])].slice(0, 8);

  // Every keyword must appear in at least one text field: (f1 LIKE k OR f2 LIKE k) AND ...
  for (const k of keywords) {
    const v = qv(k, 'query');
    conditions.push(rule.text.map((f, i) => `${i === 0 ? '' : 'OR'}${f}LIKE${v}`).join('^'));
  }

  if (!keywords.length && !filters.length) {
    throw new ServiceNowError(
      `Nothing to search for in "${String(input).slice(0, 80)}". Add words to look for (for example "open incidents about vpn"), or use query_records with an encoded query.`,
      'INVALID_REQUEST',
    );
  }
  return { table: rule.table, table_label: rule.label, query: conditions.join('^'), keywords, filters };
}
