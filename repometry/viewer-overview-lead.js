import { byId, element, link, parentPath } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { difference, formatMetric, labelOf, metricValue } from './viewer-metrics.js?v=419464a44224c972449c2a7f826a0f5718dbec82425b8b7f0453978fb94ea77c';
import { legalLink, securityLink, smellsLink, uncoveredLink } from './viewer-overview-cards.js?v=59b96852c9b85a51d05d88dca4b7e1e1f9838baf525f9d529b4690c6ec21121b';
import { href } from './viewer-route.js?v=967f9569eeabf3625bf6855874c087c6a3c58e1984fcef995f34518f274d55f7';
import { commitTime } from './viewer-trend-data.js?v=b84f3db056ddfcc046e97284d559a5eed75d2233f527922f13f82895bc54213c';
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
/**
 * Each quality area brings its own figures under the chart, and a second series drawn in grey behind the first:
 * maintainability pairs the debt ratio with the remediation time, coverage pairs the ratio with the uncovered lines.
 */
const areas = {
    debt: ['debt', 'effort', 'duplication', 'complexity'],
    coverage: ['coverage', 'coverable-lines', 'covered-lines', 'uncovered-lines'],
    legal: ['legal', 'osi-licenses', 'other-licenses', 'unknown-licenses'],
    security: ['security', 'security-high', 'security-medium', 'security-low'],
    complexity: ['complexity', 'functions', 'cognitive', 'code-lines'],
    dependencies: ['dependencies', 'direct-dependencies', 'dependencies-with-findings'],
    // The Digest: the repository's size and history.
    'code-lines': ['code-lines', 'all-lines', 'commits', 'contributors'],
};
const emptyAreas = {
    coverage: 'No coverage report for this commit.',
    security: 'No security scanner report for this commit.',
    legal: 'No license data for this commit. Add a lockfile with license data or import an SBOM.',
    dependencies: 'No dependency inventory for this commit. Add a lockfile or import an SBOM.',
};
/** Figures a lockfile may not record, such as which packages are direct: a missing value reads so, never as zero. */
const unrecorded = new Set(['direct-dependencies']);
/**
 * Counts only some inspections carry: commits and contributors, read from Git from one Repometry version on and not in a
 * shallow clone, and all lines, summed from a file inventory that early inspections lack.
 */
const partlyRecorded = new Set(['commits', 'contributors', 'all-lines']);
/** The figures that count findings lead to them; uncovered lines lead to the files that hold them. */
const findingLinks = {
    effort: smellsLink,
    duplication: sha => href({ page: 'issues', sha, category: 'duplication' }),
    'uncovered-lines': uncoveredLink,
    security: sha => securityLink(sha),
    legal: legalLink,
    'security-high': sha => securityLink(sha, 'high'),
    'security-medium': sha => securityLink(sha, 'medium'),
    'security-low': sha => securityLink(sha, 'low'),
    'dependencies-with-findings': sha => href({ page: 'dependencies', sha, show: 'findings' }),
};
/** The most complex function's line, where the details name a function of that complexity. */
function functionLink(value, sha, details) {
    const top = details?.functions.find(item => item.complexity === value);
    if (!top)
        return undefined;
    return href({ page: 'metrics', sha, file: top.path, directory: parentPath(top.path), ...top.line ? { line: top.line } : {} });
}
/**
 * Where a lead figure leads, when it counts things the report lists: remediation time to the code smells it prices,
 * duplication to the duplicated code, uncovered lines to the files that hold them, security counts to the findings,
 * and the most complex function to its line. Ratios and sizes lead nowhere.
 */
function figureLink(metric, value, sha, details) {
    if (metric === 'complexity')
        return functionLink(value, sha, details);
    return findingLinks[metric]?.(sha);
}
/** What a change is measured from: the commit's time where it has one, else the inspection's. */
function sinceWhen(previous) {
    const time = previous ? commitTime(previous) : null;
    if (time !== null)
        return `the commit of ${dateTime.format(time)}`;
    const inspectedAt = Date.parse(previous?.generatedAt ?? '');
    return Number.isFinite(inspectedAt) ? `the inspection of ${dateTime.format(inspectedAt)}` : 'the previous inspection';
}
/** A figure shows its change only when it moved, and only against an inspection under the same profile. */
function leadFigures(reports, selected, previous, area, history) {
    const read = (report, metric) => metricValue(report, metric, history.quality[report.sha], history.context?.[report.sha]);
    const comparable = previous !== undefined && history.context?.[selected.sha]?.boundary !== 'changed';
    // A figure no inspection in the history measured is left out rather than shown as a dash.
    const recorded = (metric) => !partlyRecorded.has(metric) || reports.some(report => read(report, metric) !== null);
    return (areas[area] ?? areas.debt).filter(recorded).map(metric => {
        const value = read(selected, metric);
        const prior = comparable ? read(previous, metric) : null;
        return { metric, value, change: value !== null && prior !== null ? difference(value, prior, metric) : null };
    });
}
/** A figure: a name and a value at the commit, with its change under it; a figure that is no metric has a note there. */
function figureNode(label, value, delta) {
    const node = element('div', 'figure');
    const shown = element('dd', 'figure-value');
    shown.append(value);
    node.append(element('dt', '', label), shown, delta);
    return node;
}
/** The project license the Legal chapter identified, linked to its file, first among Legal's figures; left out where none is named. */
function licenseFigure(details, sha) {
    const project = details?.project;
    if (!project?.license)
        return [];
    const file = project.licenseFile;
    const value = file ? link(href({ page: 'metrics', sha, file, directory: parentPath(file) }), project.license) : project.license;
    return [figureNode('Repo license', value, element('dd', 'figure-delta'))];
}
function figureValue({ metric, value }, sha, details) {
    if (value === null)
        return unrecorded.has(metric) ? element('span', 'figure-unrecorded', 'Not recorded') : '—';
    const destination = value > 0 ? figureLink(metric, value, sha, details) : undefined;
    return destination ? link(destination, formatMetric(value, metric)) : formatMetric(value, metric);
}
function figureDelta(figure, since) {
    const text = figure.change && figure.change.direction !== 'same' ? figure.change.text : '';
    const delta = element('dd', 'figure-delta', text);
    delta.dataset.direction = figure.change?.direction ?? 'none';
    if (text)
        delta.title = since;
    return delta;
}
/** The figures under the Overview's chart for the selected area, each with its change since the inspection before. */
export function renderLead(reports, selected, history, area, details) {
    const previous = reports[reports.indexOf(selected) + 1];
    const figures = leadFigures(reports, selected, previous, area, history);
    // An area with nothing measured at this commit says so once, instead of a row of dashes.
    if (figures.every(entry => entry.value === null)) {
        byId('lead').replaceChildren(element('p', 'lead-empty', emptyAreas[area] ?? 'Not measured for this commit.'));
        return;
    }
    const since = previous ? `Since ${sinceWhen(previous)} (${previous.sha.slice(0, 7)})` : '';
    byId('lead').replaceChildren(...area === 'legal' ? licenseFigure(details, selected.sha) : [], ...figures.map(figure => figureNode(labelOf(figure.metric), figureValue(figure, selected.sha, details), figureDelta(figure, since))));
}
