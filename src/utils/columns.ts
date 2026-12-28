/**
 * Help for answers whose names differ from the columns behind them. Tools keep the output names
 * callers know, and read them from the column ServiceNow really has. ServiceNow drops a filter or a
 * value for a column it does not have without saying so, so an input that has no column is named in a note.
 */

/**
 * Adds our own names to records: { expiry_date: 'end_date' } gives every record an expiry_date.
 * A column that did not come back gives null. A dot-walked source is removed again.
 */
export function named(records: Array<Record<string, any>>, names: Record<string, string>): any[] {
  return records.map((r) => {
    const out: Record<string, any> = { ...r };
    for (const [name, column] of Object.entries(names)) out[name] = r[column] ?? null;
    for (const column of Object.values(names)) if (column.includes('.')) delete out[column];
    return out;
  });
}

/** { note } that says which given inputs were not used and why, or {} when none was given. */
export function notUsed(args: Record<string, any>, reasons: Record<string, string>): { note?: string } {
  const given = Object.entries(reasons).filter(([name]) => args[name] !== undefined && args[name] !== '');
  return given.length ? { note: given.map(([name, why]) => `${name} was not used: ${why}`).join(' ') } : {};
}
