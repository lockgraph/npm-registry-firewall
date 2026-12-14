import { renderBarChart, renderKindChart } from './viewer-chart.js?v=1675feeafd8ae63cff14541c258fb1d9de9834679ea7277a3dd1783f4774d857';
import { count, element } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { splitter } from './viewer-layout.js?v=a52ee0f5e96a8b61d0286adf5484fb11b782fba4a03136eec43d2f83b0f6948c';
import { definitionOf } from './viewer-metrics.js?v=e7dbaae2eaa7ce59958e4dcba693fe41983dea280180afb8086aab4cebe86997';
import { availableViews, charted, currentView, defaultPeriod, licenseKinds, licenseKindsAt, viewLabel, windowOf } from './viewer-trend-data.js?v=bbcc8cfd5821132a85b6546727033dc3182acfd455fd4aba403aec1ba1b03325';
import { periodControl, viewNavigation } from './viewer-trend-nav.js?v=3fe69265302eef262a5fda71f95a36e1cfe2c44cd2d59ca19474a12d62b5e374';
import { debtChanges, seriesPoints, signedDuration, tickUnit, trendLegend } from './viewer-trend-points.js?v=bb9ac817a173ee3be3430ecae7cf9f2f940a96cabb0e9672043622cc17476b96';
import { profileLines, profileSwitch, renderSeries } from './viewer-trend-series.js?v=bc80a00e10c5a3b6ab863c3649d43926565472bac97fe632facdcee5000a2f18';
const definitions = {
    'debt-changes': 'Change in estimated remediation time from the previous inspection.',
    'license-kinds': 'Checked dependencies by license kind: OSI-approved, other licenses, and licenses that could not be identified.',
};
/** The series the page opens on: the one asked for, else technical debt, else the first this history has. */
function chosenView(views, requested) {
    const view = requested && currentView(requested);
    if (view && views.includes(view))
        return view;
    return views.includes('debt') ? 'debt' : views[0] ?? 'code-lines';
}
/** Remediation time as one bar per inspection's change; returns the legend under the chart. */
function drawDebtChanges({ data, selected, shown, frame, link }) {
    const bars = debtChanges(data, shown, selected.sha, link);
    const chart = element('div', 'chart');
    const key = element('p', 'trend-key');
    const note = element('p', 'detail legend');
    frame.append(chart, key);
    const changes = bars.some(bar => bar.boundary);
    function draw() {
        const lines = profileLines();
        renderBarChart(chart, bars, { format: signedDuration, compact: data.compact, upIsWorse: true,
            tickUnit: tickUnit(bars.map(bar => bar.value), 'effort'), boundaries: lines });
        const text = trendLegend(bars, lines);
        note.textContent = text;
        note.hidden = text === '';
        key.hidden = !changes;
        key.replaceChildren(...changes ? [profileSwitch(lines, draw)] : []);
    }
    draw();
    return note;
}
/** The license kinds at a commit as the key and the hover card name them, bottom to top. */
function kindCounts(counts) {
    return licenseKinds.map(({ kind, name }) => `${name}: ${count(counts?.[kind])}`);
}
/** Each inspection's total of checked dependencies, with every kind and the total on its hover card. */
function licensePoints({ data, selected, shown, link }) {
    return seriesPoints(data, shown, 'osi-licenses', selected.sha, link).map((entry, index) => {
        const counts = licenseKindsAt(data, shown[index]);
        const total = counts ? counts.osi + counts.other + counts.unknown : null;
        const value = total === null ? 'No measurement' : `Total: ${count(total)}`;
        return { ...entry, value: total, flag: undefined,
            title: `${entry.tip.commit}, ${entry.tip.heading}: ${counts ? `${kindCounts(counts).join(', ')}, total ${count(total)}` : value}`,
            tip: { ...entry.tip, value, change: null, notes: [...counts ? kindCounts(counts) : [], ...entry.tip.notes] } };
    });
}
/**
 * The checked dependencies by license kind, a step line each in the Legal ring's colours; the key names each kind with its count
 * at the selected commit, a kind absent from the whole window included.
 */
function drawLicenseKinds(page) {
    const { data, selected, shown, frame } = page;
    const chart = element('div', 'chart license-kinds');
    const key = element('p', 'trend-key license-kinds');
    frame.append(chart, key);
    const points = licensePoints(page);
    const counts = licenseKindsAt(data, selected);
    key.replaceChildren(...licenseKinds.map(({ kind, name, band }) => {
        const item = element('span', 'trend-key-kind');
        const swatch = element('span', 'license-swatch');
        swatch.dataset.band = band;
        item.append(swatch, name, element('span', 'trend-key-count', count(counts?.[kind])));
        return item;
    }));
    if (!points.some(point => point.value !== null)) {
        chart.append(element('p', 'detail empty', 'No measurements for this series in the shown inspections.'));
        return null;
    }
    const series = licenseKinds.map(({ kind, name, band }) => ({ name, band,
        values: shown.map(report => licenseKindsAt(data, report)?.[kind] ?? null) }));
    const summary = counts
        ? `Checked dependencies by license kind at ${selected.sha.slice(0, 7)}: ${kindCounts(counts).join(', ')}`
        : 'Checked dependencies by license kind';
    renderKindChart(chart, points, series, { format: count, compact: data.compact, summary });
    return null;
}
/**
 * The same chart as the Overview: the series, its companion in grey, and a key that switches either line. The title
 * repeats the item chosen in the sidebar; the key under the chart names each line. Returns the legend under the chart.
 */
function drawSeries({ data, selected, shown, view, frame, link }) {
    const chart = element('div', 'chart');
    const key = element('p', 'trend-key');
    const note = element('p', 'detail legend');
    frame.append(chart, key);
    const metric = view;
    if (!renderSeries({ chart, key, note, data, shown, metric, selected: selected.sha, link }, { compact: data.compact })) {
        chart.append(element('p', 'detail empty', 'No measurements for this series in the shown inspections.'));
    }
    return note;
}
/** Renders the chosen series and its controls. */
export function renderTrendsPage(container, data, selected, requested, requestedPeriod) {
    const views = availableViews(data);
    const view = chosenView(views, requested);
    const period = requestedPeriod ?? defaultPeriod(data.total ?? data.reports.length);
    const shown = charted(windowOf(data.reports, selected, period));
    const link = (sha) => data.link(sha, view, period);
    // The chart is the page; the series list is its sidebar, behind the same draggable separator as everywhere.
    const layout = element('div', 'trends-layout fx-split');
    const main = element('div', 'trend-main');
    layout.append(main, splitter(layout), viewNavigation(data, views, view, selected, period));
    // The series names the page as a title names any other page; the frame holds the period, the chart, its key, and what
    // the series means.
    const frame = element('div', 'trend-frame panel');
    const tools = element('div', 'trend-frame-tools');
    tools.append(periodControl(data, selected.sha, view, period));
    frame.append(tools);
    main.append(element('h2', 'trend-headline', viewLabel(view)), frame);
    const page = { data, selected, shown, view, frame, link };
    const draw = view === 'debt-changes' ? drawDebtChanges : view === 'license-kinds' ? drawLicenseKinds : drawSeries;
    const legend = draw(page);
    frame.append(element('p', 'detail', definitions[view] ?? definitionOf(view)));
    if (legend)
        frame.append(legend);
    container.replaceChildren(layout);
}
