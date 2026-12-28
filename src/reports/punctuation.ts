/** Plain punctuation for text an AI wrote: no long dashes. Code keeps its characters. */
const LONG_DASH = /[\u2013\u2014]/;
/** Russian, Chinese and others use the dash as grammar, so their lines stay as they are. */
const DASH_IS_GRAMMAR = /[\u0400-\u04FF\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;

function plainLine(line: string): string {
  if (!LONG_DASH.test(line) || DASH_IS_GRAMMAR.test(line)) return line;
  // A finding is read as "[HIGH] title - description", so its first dash stays a separator.
  const isFinding = /\[(?:CRITICAL|HIGH|MEDIUM|LOW|INFO)\]/i.test(line);
  const isHeading = /^\s*#{1,6}\s/.test(line);
  return line.split(/(`[^`]*`)/).map((part) => part.startsWith('`') ? part : part
    .replace(/(\d)\s?[\u2013\u2014]\s?(\d)/g, '$1 to $2')
    .replace(/(\|\s*)[\u2013\u2014](?=\s*\|)/g, '$1-')
    .replace(/(\*\*)\s+[\u2013\u2014]\s+/g, isFinding ? '$1 - ' : '$1: ')
    .replace(/\s+[\u2013\u2014]\s+/, isFinding ? ' - ' : isHeading ? ': ' : ', ')
    .replace(/\s*[\u2013\u2014]\s*/g, ', '))
    .join('');
}

export function plainPunctuation(markdown: string): string {
  let fenced = false;
  return markdown.split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return line; }
    return fenced ? line : plainLine(line);
  }).join('\n');
}
