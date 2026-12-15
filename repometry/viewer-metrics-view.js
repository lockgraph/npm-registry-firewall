import { columnMenu, tableColumns } from './viewer-columns.js?v=95a68093ee622fefc9cef87ce3c24b895e1e0d7bbf7eb75201445fb172574f85';
import { pager, pressSegment, segmented } from './viewer-controls.js?v=058a7be7e7b5b397b8cca467b6767fde54971da4e7a3cbc8d2cc7c04932b7042';
import { count, element, inside, quantity, scrollableTable } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { directorySummary, fileDetails } from './viewer-file-aside.js?v=f0191605fb96faec41815d4a9dc4e91ef2d417694d2f06a38336e5f2e636f9fc';
import { formatQuery, matches, parseQuery } from './viewer-filter.js?v=bb8e924bfc0a221173ad7c4ea86838ba6922697d1dcaf5d9f599b8d1ac5606cf';
import { pageSize } from './viewer-inspection.js?v=7be4e79f12d6321536cba117a7232adfa03928a89f4b8603ccb323414ab45129';
import { renderLanguages } from './viewer-language-bar.js?v=3cf8b53e9546c23174d3c2d2df07f3ee468cf87ff211e639f83870ec56cb686a';
import { breadcrumbs, splitView } from './viewer-layout.js?v=a52ee0f5e96a8b61d0286adf5484fb11b782fba4a03136eec43d2f83b0f6948c';
import { findingIndex } from './viewer-locations.js?v=4ec8e32abae63e505a22dc0fb190d7f0738ae1affd2f982cb18a7c737a5dcea2';
import { queryField } from './viewer-query-field.js?v=c785358c79e382382397a67db213727ae11f3d3845498ad521fdda5794d38baa';
import { suggest } from './viewer-suggest.js?v=e4fd0240958aba52ec71b0e68459503ffa874168c443900943756bf22746cc71';
import { markSort, metricsRow, sortableTable, unreadRow } from './viewer-table-cells.js?v=c6a978c1a2e2dc9f6cc3d941f9d34aa6bbbf1bbcf12ede96a8701a8d7ec9e305';
import { componentRows, entryRange, filteredFolderRows, folderRows, foldUnread, isGroup, listSummary, notInComponent, sortRows } from './viewer-table-rows.js?v=6620f649b1b65b83c39124bd5b5e3f2f0c691f0f8a7e0943ea91dae3a060d08e';
import { aggregate, componentIndex, unreadFolders } from './viewer-totals.js?v=991cd597204b9eddf5c047008c0bd0ed74e5c3194ce98d73f1a0fe2180512a6e';
const groupChoices = [['folders', 'Folders'], ['files', 'Files'], ['components', 'Components']];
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
    main.append(tools, languages, hint, tableWrap, footer);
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
            : directorySummary(aggregate(directory, files), files, filtering ? `${count(files.length)} of ${quantity(scopeFiles.length, 'file')} selected` : undefined);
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
        showAside(sidePanel(files, filtering));
    }
    refresh();
    return view;
}
