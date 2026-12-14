import { withAdvisoryLinks } from './viewer-advisory-links.js?v=c7fb125a0bc590d20eede65f44ce93e81bdcc80ef1d1e27a9273845c1d81989a';
import { count, element, fact, facts, link, quantity } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
const effects = { new: 'New', worsened: 'Worsened', improved: 'Improved', touched: 'Touched' };
export function changeHref(path, side, line) {
    const args = new URLSearchParams({ path, side });
    if (line !== undefined)
        args.set('line', String(line));
    return `#changes?${args}`;
}
export function changeFacts(review, { maintainability, security, legal, debt }) {
    const { coverage, digest } = review;
    const licenseChanges = digest?.licenseChanges?.map(change => `${change.name} ${change.before} → ${change.after}`) ?? [];
    const section = element('section', 'change-section');
    section.append(element('h3', '', 'Quality'), facts(changedFact(review, 'Maintainability', 'maintainability', effectSummary(maintainability) || 'No new or worsened issues', debtValue(debt)), changedFact(review, 'Coverage', 'coverage', coverageValue(coverage), coverage.gate ? `${coverage.gate.minimumPercent}% minimum from ${count(coverage.gate.minimumLines)} measured lines` : undefined), changedFact(review, 'Security', 'security', effectSummary(security, true) || 'No new findings'), changedFact(review, 'Legal', 'legal', effectSummary(legal) || (licenseChanges.length ? quantity(licenseChanges.length, 'license change')
        : 'No license changes'), ...licenseChanges), changedFact(review, 'Dependencies', 'dependencies', dependencyValue(digest?.dependencies))));
    const notes = [...review.unmeasured, ...review.notes, ...coverage.unmapped];
    if (notes.length) {
        const details = element('ul', 'change-notes detail');
        for (const item of notes) {
            details.append(element('li', '', ('message' in item ? item.message : item.reason) + (item.path === undefined ? '' : ` · ${item.path}`)));
        }
        section.append(details);
    }
    return section;
}
function debtValue({ added, removed }) {
    return added || removed ? `${count(added)} min added · ${count(removed)} min removed` : 'Debt unchanged';
}
function coverageValue({ imported, percent, covered, total }) {
    if (!imported)
        return 'Coverage not imported';
    return percent === null ? 'No measured lines changed' : `${percent.toFixed(2)}% · ${count(covered)} of ${quantity(total, 'line')}`;
}
function dependencyValue(dependencies) {
    return !dependencies || !Object.values(dependencies).some(total => total > 0) ? 'No changes'
        : `${count(dependencies.added)} added · ${count(dependencies.removed)} removed · ${count(dependencies.updated)} updated`;
}
function changedFact(review, label, key, value, ...context) {
    const state = review.digest?.categories[key];
    return state && state !== true && !(key === 'coverage' && review.coverage.gate?.status === 'failed') ? fact(label, 'Not measured', state.message)
        : state === undefined && review.digest !== undefined && key !== 'coverage' ? fact(label, 'Not inspected') : fact(label, value, ...context);
}
function effectSummary(issues, includeLevels = false) {
    return issues.map(({ effect, total, levels }) => `${count(total)} ${effect}${includeLevels ? ` (${levels.join(', ')})` : ''}`).join(' · ');
}
export function issueSection(issues, placement) {
    const section = element('section', 'change-section');
    section.append(element('h3', '', 'Issues'));
    if (!issues.length)
        section.append(element('p', 'detail', 'No issues on the changed lines.'));
    for (const effect of Object.keys(effects)) {
        const selected = issues.filter(issue => issue.effect === effect);
        if (!selected.length)
            continue;
        const list = element('ul', 'change-list');
        list.append(...selected.map(issue => issueRow(issue, placement(issue))));
        const group = element('details', 'change-issue-group');
        group.open = effect === 'new' || effect === 'worsened';
        group.append(element('summary', '', `${effects[effect]} · ${count(selected.length)}`), list);
        section.append(group);
    }
    return section;
}
function issueRow({ finding, before, fixed }, href) {
    const row = element('li', 'change-row change-issue');
    const title = element('span', 'change-message');
    title.append(...withAdvisoryLinks(finding.message));
    const location = finding.path ? `${finding.path}${finding.line ? `:${finding.line}` : ''}` : finding.rule;
    const details = element('span', 'detail change-path');
    details.append(href ? link(href, location) : location);
    row.append(title, details, element('span', 'change-severity detail', finding.level));
    if (before !== null)
        row.append(element('span', 'change-value detail', `${count(before)} → ${fixed ? 'Fixed' : count(finding.value)}`));
    return row;
}
export function fileSection(files, issues, coverageImported) {
    const section = element('section', 'change-section');
    section.append(element('h3', '', 'Changed files'));
    if (!files.length)
        section.append(element('p', 'detail', 'No files changed.'));
    const list = element('ul', 'change-list');
    list.append(...files.map(file => fileRow(file, issues.get(file)?.length ?? 0, coverageImported)));
    section.append(list);
    return section;
}
function fileRow(file, issueCount, coverageImported) {
    const path = file.path ?? file.previous;
    const row = element('li', 'change-row');
    const title = link(changeHref(path, file.path === null ? 'base' : 'head'), path, 'change-path');
    const status = fileStatus(file);
    const measurements = [quantity(issueCount, 'issue')];
    if (coverageImported)
        measurements.push(fileCoverage(file.coverage));
    if (status)
        measurements.unshift(status);
    row.append(title, element('span', 'detail change-path', measurements.join(' · ')));
    return row;
}
function fileStatus({ path, previous }) {
    if (path === null)
        return 'Deleted';
    if (previous === null)
        return 'Added';
    return previous === path ? undefined : `Renamed from ${previous}`;
}
function fileCoverage(coverage) {
    return coverage?.covered == null || coverage.total === null
        ? 'Coverage unavailable' : `${count(coverage.covered)} of ${count(coverage.total)} changed lines covered`;
}
