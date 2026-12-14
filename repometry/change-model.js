export const changeSchema = 'urn:repometry:schema:viewer-change:1';
export function validViewerChange(value) {
    if (!record(value) || value.schema !== changeSchema || typeof value.reason !== 'string' || !record(value.review) || !Array.isArray(value.files))
        return false;
    const { review, files, findings } = value;
    return validLanguages(value.languages, files) && validReview(review, files.length) && validFindings(findings) && files.every(validFile);
}
const verdicts = ['passed', 'failed', 'unmeasured'];
function validReview(review, changedFiles) {
    if (review.schema !== 'urn:repometry:schema:pull-review:2' || review.changedFiles !== changedFiles || !verdicts.includes(review.verdict))
        return false;
    if (!validRevision(review.mergeBase) || !validRevision(review.head) || typeof review.base !== 'string')
        return false;
    return [review.issues, review.notes, review.unmeasured].every(Array.isArray) && record(review.issueGate)
        && record(review.coverage) && Array.isArray(review.coverage.unmapped);
}
function validFindings(findings) {
    return record(findings) && record(findings.debt) && [findings.maintainability, findings.security, findings.legal].every(Array.isArray);
}
/** A file has a path, a previous path, or both. */
function validFile(file) {
    if (!record(file) || (file.path === null && file.previous === null))
        return false;
    return nullableString(file.path) && nullableString(file.previous) && Array.isArray(file.added) && Array.isArray(file.removed);
}
function nullableString(value) {
    return value === null || typeof value === 'string';
}
function validLanguages(languages, files) {
    if (languages !== undefined && !Array.isArray(languages))
        return false;
    const count = languages?.length ?? 0;
    const index = (value) => value === undefined || Number.isInteger(value) && value >= 0 && value < count;
    return (languages ?? []).every(item => record(item) && typeof item.id === 'string' && item.id !== '' && typeof item.analysed === 'boolean')
        && files.every(file => record(file) && index(file.language) && index(file.previousLanguage));
}
function validRevision(value) {
    return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
}
function record(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
