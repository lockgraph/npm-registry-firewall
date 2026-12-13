import { columnMenu, tableColumns } from './viewer-columns.js?v=f0da06bc9f56399bf53a40fd3227f4a21f0a064607639448190beed6c0345309';
import { pager, pressSegment, segmented } from './viewer-controls.js?v=058a7be7e7b5b397b8cca467b6767fde54971da4e7a3cbc8d2cc7c04932b7042';
import { count, element, inside, scrollableTable } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { directorySummary, fileDetails } from './viewer-file-aside.js?v=97617e131bb761b47043bd8ae01dc2d3e0d65d53155b9c59520e430819742428';
import { formatQuery, matches, parseQuery } from './viewer-filter.js?v=46f545a606efbd0c2a5e3fb0b788ffda8682f55f10443482ac4ee3e905b909f8';
import { pageSize } from './viewer-inspection.js?v=a0cac2f28dad113c6a6ad09168cb1ebc889cadae59e09718c9a7bd02ad90184a';
import { renderLanguages } from './viewer-language-bar.js?v=ca4b0ef66b94dd58cca43fdba618556d49a23ad886f56a8967cd5a42de13c1cf';
import { breadcrumbs, splitView } from './viewer-layout.js?v=a52ee0f5e96a8b61d0286adf5484fb11b782fba4a03136eec43d2f83b0f6948c';
import { findingIndex } from './viewer-locations.js?v=b93879c434896e8fb3b94038d4257898b76c56029d967bfc4eb9da6bf6b158b8';
import { labelOf } from './viewer-metrics.js?v=dadd4383d45d6c92f2b1872ab12c9b9677a8da4e100674dd64f74ed98b073fde';
import { queryField } from './viewer-query-field.js?v=6fd88c6e95ab2c83bc1ba5bc608736a957d7ffc16b84129e54da012ebbe4d098';
import { suggest } from './viewer-suggest.js?v=cdea44520f8871d4a35b48b5fb16339cc91231bcdce40dacf838a3d164474dee';
import { markSort, metricsRow, sortableTable, unreadRow } from './viewer-table-cells.js?v=283f941fd581618700c48f85c522f18f169ba91e45cfc26b5308c32045a9ac37';
import { componentRows, entryRange, filteredFolderRows, folderRows, foldUnread, isGroup, listSummary, notInComponent, sortRows } from './viewer-table-rows.js?v=e50d4e3621c4581e61155ba1f92fc49dc7984bc4d20caf6ffdc6a0fce7a56fc1';
import { aggregate, componentIndex, unreadFolders } from './viewer-totals.js?v=c9324050fe8d28440228dfac13b6293e8135647a6861db1dc2124b6735fac55a';
const groupChoices = [['folders', 'Folders'], ['files', 'Files'], ['components', 'Components']];
function tableNote(columns) {
    const effort = labelOf('effort');
    return 'A dash marks an unavailable measurement. Totals include measured files.'
        + (columns.some(column => column.label === effort) ? ` ${effort} is assigned to each finding’s primary file.` : '');
}
function componentHint(hint) {
    hint.hidden = false;
    hint.replaceChildren('No components are defined for this repository. Set the components key in ', element('code', '', 'repometry.config.json'), ' to compare groups of paths here.');
}
/** The Metrics page: a query, a grouping and columns over the folder's files, their languages, and the totals beside. */
export function metricsView(details, navigation, settings, directory, selectedFile) {
    const view = element('div', 'fx-view');
    const { metrics } = details;
    const columns = tableColumns();
    const scopeFiles = metrics.files.filter(entry => inside(entry.path, directory));
    const components = details.components ?? [];
    const facts = { components: componentIndex(components), findings: findingIndex(details.findings ?? []) };
    const state = {
        clauses: parseQuery(navigation.query ?? ''), text: '',
        group: isGroup(navigation.group) ? navigation.group : settings.mode === 'tree' ? 'folders' : 'files',
    };
    // Every link out of the view carries the query and the grouping, so a file opened from a selection keeps it.
    const linkTo = (options = {}) => navigation.href('metrics', { ...options, query: formatQuery(state.clauses), group: state.group });
    const trail = element('div');
    view.append(trail);
    const { split, main, showAside } = splitView();
    view.append(split);
    const pages = pager('File pages', refresh);
    const resort = () => {
        pages.page = 0;
        refresh();
    };
    const restart = () => {
        remember();
        resort();
    };
    const field = queryField(state.clauses, {
        suggestions: typed => suggest(typed, scopeFiles, facts, state.clauses),
        change: (next, typed) => {
            state.clauses = next;
            state.text = typed;
            restart();
        },
    });
    const grouping = segmented('Group by', groupChoices, state.group, value => {
        state.group = value;
        settings.mode = state.group === 'folders' ? 'tree' : 'list';
        restart();
    });
    const { menu, isVisible } = columnMenu(columns, settings, { totals: aggregate(directory, scopeFiles), files: scopeFiles }, resort);
    const tools = element('div', 'fx-tools fx-metrics-tools');
    tools.append(field.element, grouping, menu);
    const languages = element('div', 'fx-languages');
    const hint = element('p', 'fx-hint');
    hint.hidden = true;
    const table = sortableTable(columns, settings, resort);
    const footer = pages.footer();
    const tableWrap = scrollableTable(table.table, 'File and directory metrics');
    const note = element('p', 'fx-note');
    main.append(tools, languages, hint, tableWrap, footer, note);
    /** The URL follows the query, without a new history entry per keystroke. */
    function remember() {
        history.replaceState(history.state, '', navigation.href('metrics', {
            directory, ...(selectedFile ? { file: selectedFile.path } : {}), query: formatQuery(state.clauses), group: state.group
        }));
    }
    function selected(...except) {
        const kept = state.clauses.filter(clause => !except.includes(clause.kind));
        return scopeFiles.filter(entry => matches(entry, kept, facts, state.text));
    }
    function groupedRows(files, filtering) {
        hint.hidden = true;
        if (state.group === 'files')
            return files.map(entry => ({ entry, kind: 'file' }));
        if (state.group === 'folders')
            return filtering ? filteredFolderRows(files, directory) : folderRows(metrics.directories, files, directory);
        if (components.length)
            return componentRows(components, files, filtering);
        componentHint(hint);
        return [];
    }
    /** A component's name opens its files as a list, filtered by it. */
    function opener(row) {
        if (row.kind !== 'component' || row.entry.path === notInComponent)
            return undefined;
        return () => {
            state.group = 'files';
            settings.mode = 'list';
            pressSegment(grouping, 'Files');
            field.set([...state.clauses.filter(clause => clause.kind !== 'component'), { kind: 'component', value: row.entry.path }]);
        };
    }
    function toggleFold() {
        settings.unanalysed = !settings.unanalysed;
        refresh();
    }
    function sidePanel(files, filtering) {
        return selectedFile
            ? fileDetails(details, selectedFile, { ...navigation, href: (target, options) => target === 'metrics' ? linkTo(options) : navigation.href(target, options) })
            : directorySummary(aggregate(directory, files), files, filtering ? `${count(files.length)} of ${count(scopeFiles.length)} files selected` : undefined);
    }
    function refresh() {
        const files = selected();
        const filtering = state.clauses.length > 0 || state.text !== '';
        trail.replaceChildren(breadcrumbs('metrics', { href: (_, options) => linkTo(options) }, directory));
        // An empty trail would still take a gap of the view's layout.
        trail.hidden = directory === '';
        renderLanguages(languages, selected('lang', 'analysed'), state.clauses, next => field.set(next));
        const sort = columns[settings.sort] ?? columns[0];
        const rows = sortRows(groupedRows(files, filtering), settings.sort === 0, sort.value, settings.ascending);
        markSort(table.headers, isVisible, settings);
        table.headers[0].querySelector('button').textContent = state.group === 'components' ? 'Component' : 'Path';
        const keep = state.clauses.some(clause => clause.kind === 'analysed' || clause.kind === 'lockfile');
        const { display, folded } = foldUnread(rows, unreadFolders(scopeFiles), keep, settings.unanalysed);
        const visible = pages.slice(display, pageSize);
        const visibleColumns = columns.slice(1).filter((_, index) => isVisible(index + 1));
        const context = { group: state.group, columns: visibleColumns, linkTo, selected: selectedFile?.path };
        table.body.replaceChildren(...visible.map(row => row.kind === 'unread'
            ? unreadRow(folded, visibleColumns.length + 1, settings.unanalysed, toggleFold) : metricsRow(row, context, opener(row))));
        pages.result.textContent = listSummary(state.group, {
            rows: rows.length, display: display.length, files: files.length, scope: scopeFiles.length,
            range: entryRange(display, pages.page * pageSize, visible.length)
        }, filtering, !hint.hidden);
        tableWrap.hidden = rows.length === 0;
        footer.hidden = !pages.result.textContent;
        note.hidden = rows.length === 0;
        note.textContent = tableNote(visibleColumns);
        showAside(sidePanel(files, filtering));
    }
    refresh();
    return view;
}
