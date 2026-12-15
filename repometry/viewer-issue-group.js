import { withAdvisoryLinks } from './viewer-advisory-links.js?v=c7fb125a0bc590d20eede65f44ce93e81bdcc80ef1d1e27a9273845c1d81989a';
import { copyIcon, copyOnClick } from './viewer-copy.js?v=92f370a13601c2a3c05d3b9dee3986b7f8403dd3c3a91a4bfc690290812dcbdc';
import { element, externalLink, link, quantity } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { fileHref } from './viewer-file-figures.js?v=ac51e95585d01ac12a70454eebba1a60772553b278482f4ad87fe9372f961ce2';
import { allLocations, formatLocation } from './viewer-locations.js?v=4ec8e32abae63e505a22dc0fb190d7f0738ae1affd2f982cb18a7c737a5dcea2';
import { duration } from './viewer-metrics.js?v=419464a44224c972449c2a7f826a0f5718dbec82425b8b7f0453978fb94ea77c';
import { lineSnippet, renderExcerpt } from './viewer-source-view.js?v=d14c330ba6f4107fd21b8628b917b3705577c1c93a67806a990525f9b734e911';
import { highlighter } from './viewer-highlight.js?v=e05a263cd351caf1d199e900b3a4479f5fbf107cae3fc4ba70fa33765e475899';
export const issueCategories = {
    structure: 'Structure', duplication: 'Duplication', lint: 'Lint', security: 'Security', legal: 'Legal',
    dependency: 'Dependencies', secret: 'Secrets', infrastructure: 'Infrastructure',
};
export const issueLevels = { critical: 'Critical', high: 'High', medium: 'Medium', low: 'Low', unknown: 'Unknown' };
export const levelOrder = { critical: -1, high: 0, medium: 1, low: 2, unknown: 3 };
/** The work a set of findings asks for, where any of them states it. */
export function effortOf(findings) {
    if (!findings.some(item => item.effortMinutes !== undefined))
        return undefined;
    return findings.reduce((sum, item) => sum + (item.effortMinutes ?? 0), 0);
}
/** A tool, a rule or a path with nothing in it, or a line break, would make an entry the profile cannot read back. */
function plain(value) {
    return value.trim() !== '' && !/[\0\r\n]/.test(value);
}
/** A path the ignore entry can match literally: relative, normalised, with no glob or drive in it. */
export function literalPath(path) {
    if (!path || /[\0\r\n\\*?{}[\]()]/.test(path) || /^[#!]|^[a-z]:/i.test(path))
        return false;
    return path.split('/').every(part => part && part !== '.' && part !== '..');
}
/** What an entry asks the user to replace: the profile requires a reason for every ignored finding. */
export const ignoreReason = 'Why this finding is accepted';
/**
 * The profile entry that ignores a finding: in its file where the path can be matched literally, else everywhere, and
 * only what the finding is about, such as one advisory, where it names something narrower than its whole file.
 */
export function ignoreRecord(finding) {
    const { tool, rule, path, anchor } = finding;
    if (!plain(tool) || !plain(rule))
        return undefined;
    return { plugin: tool, check: rule, ...(literalPath(path) ? { path } : {}),
        ...(anchor !== undefined && anchor !== '(file)' && plain(anchor) ? { anchor } : {}), reason: ignoreReason };
}
/** What the entry matches: one advisory or finding where it has an anchor, else the rule; in the file shown or everywhere. */
function ignoreScope(finding, record) {
    const subject = record.anchor === undefined ? 'this rule'
        : finding.tool === 'advisories' && finding.rule === 'vulnerable-dependency' ? 'this advisory' : 'this finding';
    const scope = `It matches ${subject} ${record.path ? 'in the file shown' : 'across the repository'}.`;
    return record.path && record.anchor ? `${scope} Remove path to match it in every file.` : scope;
}
function ignoreSnippet(finding) {
    const record = ignoreRecord(finding);
    if (!record)
        return undefined;
    const details = element('details', 'fx-ignore');
    const title = element('summary', '', 'Ignore rule');
    const hint = element('p', 'fx-note', 'Add this entry to the profile’s ignore array, give your reason, and rerun the inspection. '
        + ignoreScope(finding, record));
    const input = element('textarea', 'fx-ignore-code');
    input.readOnly = true;
    input.rows = Object.keys(record).length + 2;
    input.wrap = 'off';
    input.value = JSON.stringify(record, null, 2);
    input.setAttribute('aria-label', 'Profile ignore rule JSON');
    const copy = element('button', 'fx-copy');
    copy.type = 'button';
    copy.title = 'Copy rule';
    copy.setAttribute('aria-label', 'Copy rule');
    copy.append(copyIcon());
    const feedback = element('p', 'fx-note fx-copy-status');
    feedback.setAttribute('role', 'status');
    copyOnClick(copy, () => input.value, {
        copied: () => {
            copy.title = 'Copied';
            feedback.textContent = 'Copied.';
            feedback.classList.add('visually-hidden');
        },
        reset: () => {
            copy.title = 'Copy rule';
            feedback.textContent = '';
        },
        refused: () => {
            input.focus();
            input.select();
            feedback.classList.remove('visually-hidden');
            feedback.textContent = 'Rule selected. Press your copy shortcut.';
        },
    });
    const code = element('div', 'fx-ignore-box');
    code.append(input, copy);
    details.append(title, hint, code, feedback);
    return details;
}
/** A place as a link into its file where the inspection has the file, else as plain code. */
function placeLink(location, context, label, className) {
    if (!context.files.has(location.path))
        return element('code', className, label);
    return link(fileHref(context.navigation, location.path, location.line), label, className);
}
/** Where the excerpt cannot load, the forge's page is one link away; without one, no gap is left. */
function excerptAway(slot, place, context) {
    const page = context.navigation.sourcePage?.(place.path, place.line);
    if (!page) {
        slot.remove();
        return;
    }
    slot.replaceChildren(externalLink(page.href, `View on ${page.provider}`, 'fx-source-forge'));
    slot.classList.add('fx-occurrence-away');
}
/** The lines a finding points at, loaded on demand; an anonymous function is named by its first line's code. */
function excerpt(finding, place, message, context, source) {
    const slot = element('div', 'fx-occurrence-code');
    void source(place.path).then(text => {
        if (text === null) {
            excerptAway(slot, place, context);
            return;
        }
        slot.append(renderExcerpt(text, { path: place.path, line: place.line, endLine: place.endLine,
            more: line => fileHref(context.navigation, place.path, line) }));
        // A tool that could not name the function said "(anonymous)"; its first line says which one it is.
        const snippet = lineSnippet(text, place.line, 48);
        if (!snippet || !finding.message.startsWith('(anonymous)'))
            return;
        const name = element('code', 'fx-occurrence-name');
        name.append(...highlighter(place.path)(snippet));
        message.replaceChildren(name, ...withAdvisoryLinks(finding.message.slice('(anonymous)'.length)));
    });
    return slot;
}
function otherPlaces(places, context) {
    if (!places.length)
        return [];
    const paths = element('ul', 'fx-event-paths');
    paths.append(...places.map(location => {
        const item = element('li');
        const label = formatLocation(location);
        item.append(context.files.has(location.path) ? placeLink(location, context, `Also ${label}`, 'fx-inline-link')
            : element('code', 'fx-path', label));
        return item;
    }));
    return [paths];
}
/** Each occurrence is bound to its code: the place, the message, and the lines themselves. */
function occurrence(finding, context) {
    const row = element('li', 'fx-occurrence');
    const [primary, ...others] = allLocations(finding);
    const head = element('div', 'fx-occurrence-head');
    // A license finding is about a dependency, not a place: its name leads, and the lockfile line is where it was read.
    const component = finding.category === 'legal' && finding.anchor && finding.anchor !== '(file)' ? finding.anchor : undefined;
    if (component)
        head.append(element('code', 'fx-component', component));
    if (primary)
        head.append(placeLink(primary, context, formatLocation(primary), 'fx-location'));
    if (finding.effortMinutes !== undefined)
        head.append(element('span', 'fx-occurrence-effort', duration(finding.effortMinutes)));
    // A message is plain text: only the advisory IDs it names become links.
    const message = element('p', 'fx-occurrence-message');
    message.append(...withAdvisoryLinks(finding.message));
    row.append(head, message);
    const source = context.navigation.source;
    const line = primary?.line;
    if (primary && line !== undefined && context.files.has(primary.path) && source)
        row.append(excerpt(finding, { ...primary, line }, message, context, source));
    row.append(...otherPlaces(others, context));
    const ignore = ignoreSnippet(finding);
    if (ignore)
        row.append(ignore);
    return row;
}
/** The findings of one rule as a group that opens to its occurrences. */
export function issueGroup(group, navigation, files) {
    const item = group[0];
    const details = element('details', 'fx-issue');
    const summary = element('summary', 'fx-issue-summary');
    const identity = element('span');
    identity.append(element('strong', '', item.rule), element('span', 'fx-note', `${item.tool} · ${issueCategories[item.category] ?? item.category}`));
    const severity = element('span', 'fx-state', issueLevels[item.level]);
    severity.dataset.state = item.level;
    const effort = effortOf(group);
    const occurrences = quantity(group.length, 'occurrence');
    // The count and the effort are two unbreakable parts: when both do not fit the column the effort takes a second line,
    // and the separator, hung after the count, falls outside the column there.
    const amount = element('span', 'fx-issue-count');
    const total = element('span', '', occurrences);
    amount.append(total);
    if (effort !== undefined) {
        total.append(element('span', 'fx-issue-separator', ' · '));
        amount.append(element('span', '', duration(effort)));
    }
    summary.append(identity, severity, amount);
    const locations = element('ul', 'fx-event-list fx-occurrences');
    // The excerpts mark their lines in the finding's own colour, as its severity badge does.
    locations.dataset.level = item.level;
    // The occurrences, and the source they load, are built when the group is first opened: a page of closed groups
    // requests nothing.
    const context = { navigation, files };
    details.addEventListener('toggle', () => {
        if (details.open && !locations.childElementCount)
            locations.append(...group.map(finding => occurrence(finding, context)));
    });
    details.append(summary, locations);
    return details;
}
