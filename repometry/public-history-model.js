/**
 * Newest first. A rebase merge gives its commits one committer time; among those the one that reaches more commits comes
 * first, since a descendant reaches every commit its ancestor reaches and itself. Without the count the SHA decides.
 */
export function compareHistoryEntries(a, b) {
    return Number(b.committedAt !== undefined) - Number(a.committedAt !== undefined)
        || (b.committedAt ?? b.generatedAt).localeCompare(a.committedAt ?? a.generatedAt)
        || (b.commitCount ?? 0) - (a.commitCount ?? 0)
        || a.sha.localeCompare(b.sha);
}
