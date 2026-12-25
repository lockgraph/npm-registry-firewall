import { validViewerChange } from './change-model.js?v=0a9c91e5337b39285f1f56dae3f8f5755d6bc417b6f5855d52c02fb5c66dc5bb';
import { decodeViewerSummary } from './viewer-summary.js?v=ec302a60e8e8d73d6fe446eafdeac1056dd88da970e956e7981fe0e622f22a6d';
import { changeFacts, changeHref, fileSection, issueSection } from './viewer-change-sections.js?v=dc6839a54402d5d3ba02b0bc9aa7a98031282916ea2cca3e752981fdcf94d67e';
import { byId, element, link, notice, quantity } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { useLanguages } from './viewer-languages.js?v=322e9b37114beb782ab550774d2206d3e34448faabce918c8c19d9b22cb27551';
import { loadSource, useSources } from './viewer-source.js?v=3ca0ee329a874f30010057bfb8454884676624c89e3df8914ae4e6829cd82208';
import { renderSource } from './viewer-source-view.js?v=d14c330ba6f4107fd21b8628b917b3705577c1c93a67806a990525f9b734e911';
const verdicts = { passed: 'Passed', failed: 'Failed', unmeasured: 'Not measured' };
export async function showChange() {
    const main = byId('main');
    const message = byId('message');
    byId('navigation').hidden = true;
    document.querySelector('.brand')?.setAttribute('href', '#changes');
    message.textContent = 'Loading change…';
    history.scrollRestoration = 'manual';
    try {
        const response = await fetch('./summary.json?v=b189fc5e197cee6fb5d472e144cfeee85d986fd329359e3c795b54b02a1cad35');
        const bundle = response.ok ? decodeViewerSummary(await response.json()) : undefined;
        if (!bundle || !validViewerChange(bundle.change))
            throw new Error('Invalid change report');
        useSources(bundle.sources);
        main.replaceChildren(changeView(bundle.change));
    }
    catch {
        notice(main, 'Could not load the change report.');
    }
}
export function changeView({ review, reason, files, findings, languages }) {
    const page = element('div', 'change-page');
    const overview = element('div');
    const source = element('section', 'change-source');
    const headFiles = new Map(files.flatMap(file => file.path === null ? [] : [[file.path, file]]));
    const baseFiles = new Map(files.flatMap(file => file.previous === null ? [] : [[file.previous, file]]));
    const bySide = { head: headFiles, base: baseFiles };
    const header = element('header', 'change-header');
    const status = element('span', 'change-verdict', verdicts[review.verdict]);
    status.dataset.verdict = review.verdict;
    const heading = element('h2', '', 'Changes');
    heading.append(status);
    const revisions = element('p', 'change-revisions');
    const base = element('code', '', review.base);
    base.title = review.mergeBase;
    const head = element('code', '', review.head.slice(0, 7));
    head.title = review.head;
    revisions.append(base, ' → ', head, element('span', '', quantity(review.changedFiles, 'changed file')));
    header.append(heading, revisions, element('p', 'change-reason', review.verdict === 'passed'
        ? 'The change meets the review thresholds.' : reason.replace(/^Review (?:failed|not measured): /, '')));
    const placement = (issue) => {
        const side = issue.fixed ? 'base' : 'head';
        const { path, line } = issue.finding;
        return path && bySide[side].has(path) ? changeHref(path, side, line) : undefined;
    };
    const fileIssues = new Map();
    for (const issue of review.issues) {
        const side = issue.fixed ? 'base' : 'head';
        const file = issue.finding.path && bySide[side].get(issue.finding.path);
        if (file)
            fileIssues.set(file, [...fileIssues.get(file) ?? [], issue]);
    }
    overview.append(header, changeFacts(review, findings), issueSection(review.issues, placement), fileSection(files, fileIssues, review.coverage.imported));
    page.append(overview, source);
    let requested;
    let overviewTop = 0;
    async function route() {
        const hash = location.hash;
        if (hash === requested)
            return;
        const query = new URLSearchParams(hash.startsWith('#changes?') ? hash.slice(9) : '');
        const path = query.get('path');
        const side = query.get('side') === 'base' ? 'base' : 'head';
        const file = path && bySide[side].get(path);
        requested = hash;
        const fromSource = overview.hidden;
        if (file && !fromSource)
            overviewTop = window.scrollY;
        overview.hidden = Boolean(file);
        source.hidden = !file;
        if (file && path)
            await openFile(file, path, side, Number(query.get('line')) || undefined);
        else if (fromSource)
            window.scrollTo({ top: overviewTop });
    }
    /** Shows a file's source on one side of the change, unless the reader has moved on while it loads. */
    async function openFile(file, path, side, line) {
        const shown = requested;
        const title = element('h2', 'change-path', path);
        const body = element('div');
        source.replaceChildren(link('#changes', 'Changes', 'change-back'), title, body);
        window.scrollTo({ top: 0 });
        if (file.whole) {
            notice(body, 'Source lines are unavailable for this file.');
            return;
        }
        notice(body, 'Loading source…');
        const text = await loadSource(side === 'base' ? review.mergeBase : review.head, path);
        if (requested !== shown)
            return;
        if (text === null) {
            notice(body, 'Source is unavailable in this checkout.');
            return;
        }
        // Only the shown file is registered: a path on both sides of the change takes the language of the side on screen.
        useLanguages({ languages, files: [{ path, language: side === 'base' ? file.previousLanguage : file.language }] });
        const notes = (fileIssues.get(file) ?? []).flatMap(({ finding, fixed }) => ((side === 'base') !== fixed || !finding.line) ? [] :
            [{ line: finding.line, level: finding.level, title: finding.rule, message: finding.message }]);
        renderSource(body, text, { path, line, notes, functions: [], changed: side === 'base' ? file.removed : file.added,
            choose: number => history.replaceState(history.state, '', changeHref(path, side, number)) });
    }
    window.addEventListener('hashchange', () => { void route(); });
    void route();
    return page;
}
