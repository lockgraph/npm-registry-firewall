import { renderSunburst } from './viewer-code-map.js?v=09917e7a16a78b8768cc882bceb5bcf9bf310e7c56f87361c886d327ef2365ef';
import { dependencyRing } from './viewer-dependency-ring.js?v=2b36f2fb2917ac4db881905834f5a4fe3e9594aeaff4309a1b8a58652aa07c3a';
import { codeByLanguage, languageRing } from './viewer-language-ring.js?v=a465de55b52b0777cb03ef1db1b44446b2a77d9e8536ce65ddca2d83a5032331';
import { levelState } from './viewer-dependency-cells.js?v=716800d791a45a57c702f555261dc07edcac9735fbf3513de85b84f15d00b435';
import { loadDependencies, loadedDependencies } from './viewer-dependency-data.js?v=62d466287d93961097a4b7de7ee87c896a084e81a2d7c3c8a493cae398e29197';
import { dependencyRows, findingLevels, findingsSort, hasFindings, packageRoute, worstFinding } from './viewer-dependency-rows.js?v=d4580ce53f81335d4d11d65ebf0900ad1043f6357dd9675ddf6523e523321e9d';
import { basename, byId, count, element, link, notice, parentPath, quantity } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { hotspotScore, scorePeak } from './viewer-file-figures.js?v=ac51e95585d01ac12a70454eebba1a60772553b278482f4ad87fe9372f961ce2';
import { licenseRing } from './viewer-license-ring.js?v=0e97407ae4b464e5ca2a008a7f1074e9184129387e9a2a72729ae8bb17ba048d';
import { securityCategories } from './viewer-files.js?v=c747f74bfcdbbf70ce006cb11e978369829b7a5da91cc988aca9cb264595afa0';
import { band, bandLimits } from './viewer-map-scale.js?v=3682a8ba9cf60c391377a22676fc8abd9c10492abed026a64aaba906483866d5';
import { mapStub } from './viewer-map-shape.js?v=d1349bba99b4861596f5609fd5da863bdadf17b473fba329cde439efc74914f5';
import { securityGrades, securityRisks } from './viewer-metrics.js?v=419464a44224c972449c2a7f826a0f5718dbec82425b8b7f0453978fb94ea77c';
import { href } from './viewer-route.js?v=967f9569eeabf3625bf6855874c087c6a3c58e1984fcef995f34518f274d55f7';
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
