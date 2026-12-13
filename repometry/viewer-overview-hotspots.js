import { renderSunburst } from './viewer-code-map.js?v=3d0d689a9ac9a04e9949ee60e532f68831118a22969b1d48151533e7ad92e5f2';
import { dependencyRing } from './viewer-dependency-ring.js?v=531f2f3a92e280e7a4ee4435c43b505e69534b2b8002b2eeaf72f9b340808d6a';
import { codeByLanguage, languageRing } from './viewer-language-ring.js?v=42fcc136e42873f200774bf314cc66ae09424a8a791947f96d200aa41e4c3ed7';
import { levelState } from './viewer-dependency-cells.js?v=b758f6448ae4f4f76a78be75cf298c40aaa12d32c4d2dde1a7f9f08873c00c2f';
import { loadDependencies, loadedDependencies } from './viewer-dependency-data.js?v=ee0d0ca644bd7183daf6877c533c7f5a73b9a85d6b5bb0e1a93d9c656a015953';
import { dependencyRows, findingLevels, findingsSort, hasFindings, packageRoute, worstFinding } from './viewer-dependency-rows.js?v=314cffc30a98b31429c9c23dc4a23a6a0e33afb9fd3feb3ded9f79a18492556c';
import { basename, byId, count, element, link, notice, parentPath, quantity } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { hotspotScore, scorePeak } from './viewer-file-figures.js?v=d1f5e1e571756e08fa9ce130f83b057d8e9c58ba6199ed66867b629491db2b1f';
import { licenseRing } from './viewer-license-ring.js?v=1084cc938c75184b7b6dd76b2a2b0fd67d7f3fc53a35d4146bc55d64a7b798da';
import { securityCategories } from './viewer-files.js?v=d4f3af3719114b60d68b186596288a871f98323c0ac2b7fa3918d580ecdeec2c';
import { band, bandLimits } from './viewer-map-scale.js?v=ff5219add17091927dd37e5618bbf67bd8fb06368ba8fdb952a8b5088fb290b1';
import { mapStub } from './viewer-map-shape.js?v=d1349bba99b4861596f5609fd5da863bdadf17b473fba329cde439efc74914f5';
import { securityGrades, securityRisks } from './viewer-metrics.js?v=dadd4383d45d6c92f2b1872ab12c9b9677a8da4e100674dd64f74ed98b073fde';
import { href } from './viewer-route.js?v=3677624681c6b00c1c8e1001f53bdbbc0d3a5e947cbb855882363633b357d2b4';
const titles = {
    complexity: 'Maintainability hotspots',
    cognitive: 'Cognitive complexity hotspots',
    duplication: 'Duplication hotspots',
    missedLines: 'Coverage hotspots',
};
/** What the Overview ranks for each quality area: coverage by uncovered lines, the rest by complexity. */
function hotspotOf(area) {
    if (area === 'coverage')
        return 'missedLines';
    return area === 'cognitive' || area === 'duplication' ? area : 'complexity';
}
/** The ranking's heading and link show only when there is something to rank. */
function listHeading(visible) {
    byId('overview-hotspots-title').parentElement.hidden = !visible;
}
/** Nothing measured: the grey map stands alone; the quality area's tab already says what is missing. */
function unranked() {
    listHeading(false);
    byId('overview-hotspot-list').replaceChildren();
}
function allLink(target, visible) {
    const all = document.querySelector('#all-hotspots');
    all.href = target;
    all.hidden = !visible;
}
/** The compact map, drawn again in place when its shape changes. */
function overviewMap(details, sha, options) {
    const chart = byId('overview-sunburst');
    const map = () => chart.replaceChildren(renderSunburst(details, {
        ...options, compact: true, href: (page, link) => href({ page, sha, ...link }), reshape: map,
    }));
    map();
}
/** A ranked file: its name over its folder, linked, with its score in a chip. A file in the root has no folder to name. */
function hotspotRow(path, target, chip) {
    return rankedRow(basename(path), parentPath(path), target, chip);
}
/** A ranked row: a name over the place it sits in, linked, with its score in a chip. */
function rankedRow(title, directory, target, chip) {
    const label = element('span', 'hotspot-name');
    label.append(element('strong', '', title));
    if (directory)
        label.append(element('small', '', directory));
    const anchor = link(target, '');
    anchor.append(label, chip);
    const row = element('li');
    row.append(anchor);
    return row;
}
/** The ranked rows, or a quiet line saying there is nothing to rank. */
function ranking(rows, empty) {
    const output = byId('overview-hotspot-list');
    if (!rows.length) {
        notice(output, empty);
        return;
    }
    const list = element('ol', 'overview-hotspot-list');
    list.append(...rows);
    output.replaceChildren(list);
}
/** A level as a chip in the steps of the security mark, as the map colours them. */
function levelChip(level, title) {
    const chip = element('span', 'chip chip-level', securityGrades[level]);
    chip.dataset.level = String(level);
    chip.title = title;
    return chip;
}
function rankedFiles(details, metric) {
    const byPath = new Map(details.metrics.files.map(file => [file.path, file]));
    return (details.metrics.hotspots[metric] ?? []).slice(0, 5).map(path => {
        const entry = byPath.get(path);
        return { path, value: entry ? hotspotScore(entry, metric) : null, entry };
    });
}
/** The Overview's hotspot column for the selected quality area: the compact map and the top five files. */
export function renderOverviewHotspots(details, sha, area, scanned, legal) {
    const aside = byId('overview-hotspots');
    aside.removeAttribute('aria-busy');
    aside.classList.remove('overview-stale');
    listHeading(true);
    if (area === 'legal')
        renderLegalHotspots(details, sha, legal);
    else if (area === 'security')
        renderSecurityHotspots(details, sha, scanned);
    else if (area === 'dependencies')
        renderDependencyHotspots(details, sha);
    else if (area === 'code-lines')
        renderDigestHotspots(details, sha);
    else
        renderFileHotspots(details, sha, hotspotOf(area));
}
/** The files a measure ranks, on the map coloured by that measure. */
function renderFileHotspots(details, sha, metric) {
    byId('overview-hotspots-title').textContent = titles[metric];
    overviewMap(details, sha, { metric });
    allLink(href({ page: 'hotspots', sha }), true);
    const top = rankedFiles(details, metric);
    const peak = scorePeak(top.map(item => item.value));
    const rows = top.map(({ path, value, entry }) => {
        const score = element('span', 'chip', count(value));
        const step = value !== null && entry ? String(band(entry, metric, value, peak, bandLimits(details, metric))) : undefined;
        // Coverage takes the grade steps, as its map and mark do; the other measures the heat steps.
        if (step !== undefined && metric === 'missedLines') {
            score.classList.add('chip-level');
            score.dataset.level = step;
        }
        else if (step !== undefined)
            score.dataset.band = step;
        return hotspotRow(path, href({ page: 'metrics', sha, file: path, directory: parentPath(path) }), score);
    });
    if (!rows.length && metric === 'missedLines' && !details.metrics.files.some(file => file.lineCoverage))
        unranked();
    else
        ranking(rows, 'No files in this ranking.');
}
/** Each file's worst finding, in the steps of the security mark. */
const levelSteps = { low: 1, unknown: 1, medium: 2, high: 3, critical: 4 };
function securityFindings(details) {
    const sensitive = new Set(securityCategories);
    return (details.findings ?? []).filter((finding) => sensitive.has(finding.category) && Boolean(finding.path));
}
/**
 * Security has no measure of its own on the map: the map shows sizes in grey, and the list ranks files by their
 * scanner findings. Without a scanner report there is nothing to rank, and the grey map says so.
 */
function renderSecurityHotspots(details, sha, scanned) {
    byId('overview-hotspots-title').textContent = 'Security hotspots';
    const findings = securityFindings(details);
    const levels = new Map();
    const counts = new Map();
    for (const finding of findings) {
        levels.set(finding.path, Math.max(levels.get(finding.path) ?? 0, levelSteps[finding.level]));
        counts.set(finding.path, (counts.get(finding.path) ?? 0) + 1);
    }
    overviewMap(details, sha, { metric: 'complexity', ...scanned ? { levels } : { muted: true } });
    allLink(href({ page: 'issues', sha }), scanned);
    if (!scanned) {
        unranked();
        return;
    }
    // The worst level first, then the most findings; the chip names the level, as the map colours it.
    const top = [...levels].sort((a, b) => b[1] - a[1] || counts.get(b[0]) - counts.get(a[0]) || a[0].localeCompare(b[0])).slice(0, 5);
    ranking(top.map(([path, level]) => hotspotRow(path, href({ page: 'issues', sha, query: path }), levelChip(level, `${securityRisks[level]} · ${quantity(counts.get(path), 'finding')}`))), 'No security findings.');
}
/**
 * Legal has no files to map: the ring shows the checked dependencies by license kind, and the list names the
 * dependencies the policy flagged, the most severe first, each leading to its findings.
 */
function renderLegalHotspots(details, sha, legal) {
    byId('overview-hotspots-title').textContent = 'Flagged dependencies';
    byId('overview-sunburst').replaceChildren(licenseRing(legal));
    allLink(href({ page: 'issues', sha, category: 'legal' }), legal !== undefined);
    if (legal === undefined) {
        unranked();
        return;
    }
    const flagged = (details.findings ?? []).filter(finding => finding.category === 'legal' && finding.anchor && finding.anchor !== '(file)');
    const top = [...flagged].sort((a, b) => levelSteps[b.level] - levelSteps[a.level] || a.anchor.localeCompare(b.anchor)).slice(0, 5);
    ranking(top.map(finding => {
        const target = href({ page: 'issues', sha, category: 'legal', query: finding.anchor });
        return rankedRow(finding.anchor, finding.path ?? '', target, levelChip(levelSteps[finding.level], finding.message));
    }), 'No flagged dependencies.');
}
/** The Digest's column: the code by language as a ring, and the largest files by code lines. */
function renderDigestHotspots(details, sha) {
    byId('overview-hotspots-title').textContent = 'Largest files';
    byId('overview-sunburst').replaceChildren(languageRing(details));
    const largest = details.metrics.files.filter(entry => (entry.quality?.codeLines ?? 0) > 0)
        .sort((left, right) => right.quality.codeLines - left.quality.codeLines || left.path.localeCompare(right.path)).slice(0, 5);
    allLink(href({ page: 'metrics', sha }), largest.length > 0);
    const rows = largest.length && codeByLanguage(details.metrics.files).length ? largest.map(({ path, quality }) => {
        const target = href({ page: 'metrics', sha, file: path, directory: parentPath(path) });
        return hotspotRow(path, target, element('span', 'chip', count(quality.codeLines)));
    }) : [];
    ranking(rows, 'No code lines in this inspection.');
}
/**
 * Dependencies have no files to map either: the ring splits the packages by the label sets their lockfiles gave them,
 * and the list names the first packages the Dependencies page shows with findings, legal findings and advisories alike,
 * in its order: the most severe first, then the most findings. Both read the inspection's dependency file.
 */
function renderDependencyHotspots(details, sha) {
    const inputs = details.licenseInputs;
    const asset = details.dependencyAsset;
    byId('overview-hotspots-title').textContent = 'Packages with findings';
    const ring = dependencyRing(inputs, asset);
    byId('overview-sunburst').replaceChildren(ring);
    allLink(href({ page: 'dependencies', sha, show: 'findings' }), Boolean(inputs?.length));
    if (!inputs?.length || asset === undefined) {
        unranked();
        return;
    }
    const rank = (inventory) => {
        const rows = inventory ? dependencyRows(inventory, details.findings) : [];
        const flagged = rows.filter(hasFindings);
        ranking(flagged.sort((a, b) => findingsSort(a) - findingsSort(b)).slice(0, 5).map(row => {
            const target = href({ page: 'dependencies', sha, ...packageRoute(rows, row) });
            // The chip names the worst level; a legal finding at that level says what was flagged.
            const level = findingLevels(row)[0];
            const legal = worstFinding(row.findings);
            return rankedRow(row.item.name, row.input.path, target, levelState(legal?.level === level ? legal : { level }));
        }), 'No packages with findings.');
    };
    const known = loadedDependencies(asset);
    if (known)
        return rank(known);
    // Until the file arrives the list stays empty, as the ring shows its frame alone; a ring replaced meanwhile means
    // another commit or area took the column.
    byId('overview-hotspot-list').replaceChildren();
    void loadDependencies(asset).then(inventory => { if (ring.isConnected)
        rank(inventory); });
}
/**
 * The hotspot column while the inspection loads. A map and ranking already on screen stay, dimmed, until the next ones
 * replace them; on a first visit placeholders of the same size hold the column, so nothing beside it moves.
 */
export function overviewStub(sha) {
    const chart = byId('overview-sunburst');
    const output = byId('overview-hotspot-list');
    allLink(href({ page: 'hotspots', sha }), true);
    const aside = byId('overview-hotspots');
    aside.setAttribute('aria-busy', 'true');
    listHeading(true);
    if (chart.querySelector('.fx-sunburst:not(.fx-map-stub)') && output.querySelector('.overview-hotspot-list')) {
        aside.classList.add('overview-stale');
        return;
    }
    chart.replaceChildren(mapStub());
    const list = element('ol', 'overview-hotspot-list overview-hotspot-stub');
    for (let row = 0; row < 5; row++) {
        const item = element('li');
        item.innerHTML = '<span><span class="stub-line"></span><span class="stub-line stub-line-short"></span></span><span class="stub-chip"></span>';
        list.append(item);
    }
    output.replaceChildren(list);
}
