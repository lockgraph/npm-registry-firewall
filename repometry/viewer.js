import { showChange } from './viewer-changes.js?v=1ab8d2f3f8a208ca19a96a86c6d8806751f0db68563ade65ef9c2a4e5043801f';
import { createCommitPicker } from './viewer-commit-picker.js?v=fa198f932ab5a235803fc9b0f18b90ebd83900367b7ed9b516792ed51ceea195';
import { emptyDependencies } from './viewer-dependency-aside.js?v=051f075d2eaf630b436f40c334b404b1af21e8a261893e03192cc68a8aaf72df';
import { dependencyCounts, loadDependencies, loadedDependencies } from './viewer-dependency-data.js?v=62d466287d93961097a4b7de7ee87c896a084e81a2d7c3c8a493cae398e29197';
import { dependenciesView } from './viewer-dependencies.js?v=d3cde61231086b52fd10a5753232fa3541b6b2860a6b710f3626040c6de21fff';
import { loadViewerData, ViewerSummaryChanged } from './viewer-data.js?v=9b904cf8dcdb1d144eac2cb6478166367b406357c70b22d27b0188bccf119a49';
import { byId, notice } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { renderFileView } from './viewer-files.js?v=c747f74bfcdbbf70ce006cb11e978369829b7a5da91cc988aca9cb264595afa0';
import { useCatalog } from './viewer-metrics.js?v=419464a44224c972449c2a7f826a0f5718dbec82425b8b7f0453978fb94ea77c';
import { renderInspection, renderQuality, renderRepository, renderScannerContext } from './viewer-overview-cards.js?v=59b96852c9b85a51d05d88dca4b7e1e1f9838baf525f9d529b4690c6ec21121b';
import { overviewStub, renderOverviewHotspots } from './viewer-overview-hotspots.js?v=1509e6ca3e3f403240087f117a357bb288b665e265cdb34ddc86a180da62172d';
import { renderLead } from './viewer-overview-lead.js?v=03f32e5ce440b0c97168dcb06664ed562b32beb936a06201103421a4a231cd92';
import { renderProfile } from './viewer-profile.js?v=1afe7b0953b4e9b9260ecf70a722a9807f008cadb397c2dbd5caa184f240daa4';
import { areaHash, href, isFilePage, needsDetails, pages, readRoute } from './viewer-route.js?v=967f9569eeabf3625bf6855874c087c6a3c58e1984fcef995f34518f274d55f7';
import { areaMetrics, areaOf, firstArea, renderTrend, showPage, showTitle, updateDetailsTabs, updateTabs, verdictTabs } from './viewer-shell.js?v=d81c9b64519abea5785e919306e1bac740047b1431c54ba7d4cc0694127e1ed1';
import { loadSource, sourcePage, useSources } from './viewer-source.js?v=3ca0ee329a874f30010057bfb8454884676624c89e3df8914ae4e6829cd82208';
import { renderTrendsPage } from './viewer-trends.js?v=d052f067a45b7b83fce9cbae45fee35efe1d28dae257283b26c400fabf030d5e';
const mode = document.querySelector('meta[name="repometry-view"]')?.content;
showTitle();
document.querySelector('.skip')?.addEventListener('click', (event) => {
    event.preventDefault();
    byId('main').focus();
});
const message = byId('message');
if (mode === 'change')
    await showChange();
else {
    try {
        const data = await loadViewerData(mode);
        if (data.reports.length === 0)
            message.textContent = 'No commit inspections yet.';
        else
            start(data);
    }
    catch {
        message.textContent = 'Could not load inspection history.';
    }
}
function start(data) {
    const { reports, quality, context, counts, branch, metrics, sources, loadDetails } = data;
    useCatalog(metrics);
    useSources(sources);
    renderRepository(sources);
    const commits = new Set(reports.map(report => report.sha));
    const bySha = new Map(reports.map(report => [report.sha, report]));
    const cached = new Map();
    const pending = new Map();
    const compact = window.matchMedia('(max-width: 43rem)');
    const history = { quality, context };
    let revision = 0;
    let loading = data.loadOlder !== undefined;
    let historyFailed = false;
    const route = () => readRoute(location.hash, commits, reports[0].sha, loading || historyFailed);
    // A link to an area, as a badge's, opens the Overview on it.
    const linkedArea = route().area;
    let chartMetric = linkedArea ? areaMetrics[linkedArea] : firstArea(data);
    function selectedDetails(sha) {
        const recent = cached.get(sha);
        if (recent) {
            cached.delete(sha);
            cached.set(sha, recent);
            return Promise.resolve(recent);
        }
        const existing = pending.get(sha);
        if (existing)
            return existing;
        const request = loadDetails(sha).catch(error => {
            if (error instanceof ViewerSummaryChanged && route().sha === sha)
                location.reload();
            return null;
        }).then(asset => {
            if (!asset)
                return null;
            if (asset.context)
                context[sha] = { ...asset.context, boundary: context[sha]?.boundary ?? asset.context.boundary };
            cached.set(sha, asset.inspection);
            // Keep the selected inspection and its recent neighbors. A late response cannot evict the selected one.
            if (cached.size > 3) {
                const selected = route().sha;
                cached.delete([...cached.keys()].find(key => key !== selected));
            }
            return asset.inspection;
        }).finally(() => pending.delete(sha));
        pending.set(sha, request);
        return request;
    }
    const commit = createCommitPicker(byId('commit-control'), reports, sha => {
        const { page, view, period } = route();
        location.hash = href({ page, sha, view, period });
    }, branch);
    const markVerdict = verdictTabs(metric => {
        chartMetric = metric;
        // The address names the area, so a copied link opens it; replacing it keeps the tabs out of the back button.
        const area = areaOf(metric);
        if (area && route().page === 'overview')
            window.history.replaceState(window.history.state, '', areaHash(location.hash, area));
        const { sha } = route();
        const report = bySha.get(sha);
        if (!report)
            return;
        renderTrend(trendData(), report, chartMetric, compact.matches);
        renderLead(reports, report, history, chartMetric, cached.get(sha));
        const details = cached.get(sha);
        if (details)
            renderOverviewHotspots(details, sha, chartMetric, context[sha]?.security !== undefined, quality[sha]?.legal);
    });
    markVerdict(chartMetric);
    commit.hidden = false;
    for (const item of document.querySelectorAll('[data-loaded]'))
        item.hidden = false;
    function trendData() {
        return {
            reports, quality, context, total: data.total, compact: compact.matches,
            link: (sha, view, period) => href({ page: 'trends', sha, view, period }),
        };
    }
    function refreshTabs(page, sha, version, detail) {
        const row = counts[sha];
        if (row)
            updateTabs(page, row.findingCount, row.diagnosticCount);
        else if (cached.has(sha))
            updateDetailsTabs(page, cached.get(sha));
        void detail?.then(details => {
            if (!details || version !== revision)
                return;
            updateDetailsTabs(page, details);
            renderScannerContext(context[sha], sha, { counts: dependencyCounts(bySha.get(sha)), findings: details.findings });
        });
    }
    /** The profile draws at once from the summary, and again with the details: exclusions, rules and ignores. */
    function showSettings(report, version, detail) {
        const newest = reports[0];
        const draw = (details) => renderProfile(byId('settings-content'), {
            report, context: context[report.sha], details,
            latest: { report: newest, quality: quality[newest.sha], context: context[newest.sha] },
        });
        draw(cached.get(report.sha));
        if (!cached.has(report.sha))
            void detail?.then(details => {
                if (details && version === revision)
                    draw(details);
            });
    }
    /** The Dependencies page: the details name the package list, loaded on demand and reused while cached. */
    function showDependencies(target, details, current, sha, version) {
        const path = details.dependencyAsset;
        // The summary's counts say whether the advisory check ran and whether the inspection looked for lockfiles at all.
        const counts = dependencyCounts(bySha.get(sha));
        if (path === undefined) {
            target.replaceChildren(emptyDependencies(counts));
            return;
        }
        const draw = (inventory) => target.replaceChildren(dependenciesView(details, inventory, current, route => href({ ...route, sha }), counts));
        const ready = loadedDependencies(path);
        if (ready) {
            draw(ready);
            return;
        }
        notice(target, 'Loading dependencies…');
        whenLoaded(loadDependencies(path), version, draw, target, 'Could not load the dependency list.');
    }
    /** Draws what a request brings unless the reader has moved on meanwhile, or says that it brought nothing. */
    function whenLoaded(request, version, draw, target, failure) {
        void request?.then(value => {
            if (version !== revision)
                return;
            if (value)
                draw(value);
            else
                notice(target, failure);
        });
    }
    /** The Overview's hotspots, or a page that reads one inspection, drawn once its details are here. */
    function showDetails(current, report, version, detail) {
        const page = current.page;
        const target = byId(page === 'overview' ? 'overview-hotspot-list' : `${page}-content`);
        const display = (details) => {
            if (page === 'dependencies') {
                showDependencies(target, details, current, report.sha, version);
                return;
            }
            if (isFilePage(page)) {
                renderFileView(target, page, details, {
                    directory: current.directory ?? '', file: current.file ?? '', query: current.query, group: current.group, line: current.line,
                    category: current.category, level: current.level, rank: current.rank, layer: current.layer,
                    source: path => loadSource(report.sha, path),
                    sourcePage: (path, line) => sourcePage(report.sha, path, line),
                    href: (destination, options) => href({ page: destination, sha: report.sha, ...options }),
                });
                return;
            }
            // The details name the most complex function, so its figure can now lead to its line.
            renderLead(reports, report, history, chartMetric, details);
            renderOverviewHotspots(details, report.sha, chartMetric, context[report.sha]?.security !== undefined, quality[report.sha]?.legal);
        };
        const existing = cached.get(report.sha);
        if (existing) {
            display(existing);
            return;
        }
        if (page === 'overview')
            overviewStub(report.sha);
        else
            notice(target, 'Loading inspection details…');
        whenLoaded(detail, version, display, target, 'Could not load inspection details.');
    }
    /** The selected commit is not among those loaded: older ones are still loading, or could not be loaded. */
    function showMissing() {
        message.textContent = historyFailed ? 'Could not load older inspections.' : 'Loading older inspections…';
        for (const page of pages)
            byId(page).hidden = true;
    }
    function render() {
        const current = route();
        const version = ++revision;
        const report = bySha.get(current.sha);
        message.hidden = report !== undefined;
        if (!report)
            return showMissing();
        const { page } = current;
        const linked = current.area && areaMetrics[current.area];
        if (page === 'overview' && linked && linked !== chartMetric) {
            chartMetric = linked;
            markVerdict(chartMetric);
        }
        commit.set(report.sha);
        showPage(current);
        renderInspection(report);
        renderQuality(report, quality[report.sha]);
        if (page === 'overview')
            renderLead(reports, report, history, chartMetric, cached.get(report.sha));
        renderScannerContext(context?.[current.sha], report.sha, { counts: dependencyCounts(report), findings: cached.get(report.sha)?.findings });
        const detail = needsDetails(page) ? selectedDetails(report.sha) : undefined;
        refreshTabs(page, report.sha, version, detail);
        if (page === 'overview')
            renderTrend(trendData(), report, chartMetric, compact.matches);
        if (page === 'trends')
            renderTrendsPage(byId('trends-content'), trendData(), report, current.view === 'advisories' ? undefined : current.view, current.period);
        else if (page === 'settings')
            showSettings(report, version, detail);
        else
            showDetails(current, report, version, detail);
    }
    window.addEventListener('hashchange', render);
    compact.addEventListener('change', render);
    render();
    if (data.loadOlder)
        requestAnimationFrame(() => requestAnimationFrame(() => {
            void data.loadOlder().then(older => {
                const awaitingSelection = !bySha.has(route().sha);
                for (const report of older) {
                    commits.add(report.sha);
                    bySha.set(report.sha, report);
                }
                loading = false;
                useCatalog(metrics);
                commit.add(older);
                if (awaitingSelection || route().page === 'trends')
                    render();
            }, () => {
                loading = false;
                historyFailed = true;
                if (!bySha.has(route().sha))
                    render();
            });
        }));
}
