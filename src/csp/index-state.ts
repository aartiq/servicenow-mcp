/**
 * Accepted Craft index state per store and craft (data-model.md#craft-index, freshness rules).
 * Rejects rollbacks, two different entries with one timestamp, and rewritten or removed publications.
 */
import { CspError, canonicalJson, isPlainObject } from './json.js';
import { validateCraftIndex } from './metadata.js';

const R = 'data-model.md#craft-index';

export class IndexState {
  private readonly accepted = new Map<string, Record<string, unknown>>();

  /** Validate and accept an index entry, or throw a store fault and keep the previous entry. */
  accept(storeUri: string, craftId: string, index: Record<string, unknown>): Record<string, unknown> {
    validateCraftIndex(index, craftId, storeUri);
    const key = `${storeUri}#${craftId}`;
    const prev = this.accepted.get(key);
    if (prev) {
      const prevAt = prev.updated_at as string;
      const nextAt = index.updated_at as string;
      if (nextAt < prevAt) throw new CspError(`store fault: index for ${craftId} is older than one already accepted`, R);
      if (nextAt === prevAt && canonicalJson(prev) !== canonicalJson(index)) {
        throw new CspError(`store fault: two different index entries for ${craftId} share updated_at ${nextAt}`, R);
      }
      const pr = prev.revisions as Record<string, Record<string, unknown>>;
      const nr = index.revisions as Record<string, Record<string, unknown>>;
      for (const [d, pub] of Object.entries(pr)) {
        const now = nr[d];
        if (!now) throw new CspError(`store fault: revision ${d} was removed from the index`, R);
        for (const f of ['published_at', 'by', 'source']) {
          if (JSON.stringify(pub[f]) !== JSON.stringify(now[f])) throw new CspError(`store fault: publication ${f} of ${d} changed`, R);
        }
        if (isPlainObject(pub.deleted) && !isPlainObject(now.deleted)) throw new CspError(`store fault: deleted revision ${d} came back`, R);
      }
    }
    this.accepted.set(key, index);
    return index;
  }

  get(storeUri: string, craftId: string): Record<string, unknown> | undefined {
    return this.accepted.get(`${storeUri}#${craftId}`);
  }
}
