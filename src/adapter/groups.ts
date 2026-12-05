import type { MentionList, MentionListQuery, MentionStatus, NotFoundRow } from "../contract.js";

/**
 * The mentions group, optional per site. Every write throws VersionConflictError when
 * expectedVersion is not what the site holds, NotFoundError for a missing id and RefusedError when
 * the site's own rules refuse. The write and the cache purge it needs are one unit, run together in
 * the method, and the method reports whether the purge worked.
 */
export interface MentionsAdapter {
  /** Newest first. `counts` and `expiring` cover the whole queue, not the page. */
  list(query: MentionListQuery): Promise<MentionList>;
  /** Approve or reject. Refuse (RefusedError) a mention that is not yet verified or that failed verification. */
  decide(
    id: string,
    input: { decision: "approve" | "reject"; expectedVersion: string; changeId: string },
  ): Promise<{ status: MentionStatus; version: string; purged: boolean | null }>;
  /**
   * Optional: takes an approved or rejected mention back to pending, as it was before the
   * decision, so a decision can be undone. Refuse (RefusedError) any other status. Absent: a reset answers 501.
   */
  reset?(
    id: string,
    input: { expectedVersion: string; changeId: string },
  ): Promise<{ status: MentionStatus; version: string; purged: boolean | null }>;
  /** Removes the only copy of what a stranger sent. */
  delete(
    id: string,
    input: { expectedVersion: string; changeId: string },
  ): Promise<{ purged: boolean | null }>;
  /** Removes failed and rejected mentions past the site's retention windows, and reports how many. */
  sweep(input: { changeId: string }): Promise<{ failed: number; rejected: number }>;
}

/** What a 404 report is asked for: site-runtime's `notFoundReport` options, checked and filled in. */
export interface NotFoundOptions {
  days: number;
  limit: number;
  includeProbes: boolean;
}

/** The insight group, optional per site: what the site counted about its own pages. Read only. */
export interface InsightAdapter {
  /**
   * The most-hit missing paths of the last `days` UTC days, at most `limit`, probes only with `includeProbes`. A site
   * that counts its 404s with site-runtime's `./not-found` answers `(options) => notFoundReport(env.DB, options)`.
   */
  notFound(options: NotFoundOptions): Promise<NotFoundRow[]>;
}
