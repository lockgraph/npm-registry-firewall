import { columnMenu, tableColumns } from './viewer-columns.js?v=c13596a0e49389b92edd6b2d2fe5b4dc4a818602e144f1a3003da44173ca019e';
import { pager, pressSegment, segmented } from './viewer-controls.js?v=058a7be7e7b5b397b8cca467b6767fde54971da4e7a3cbc8d2cc7c04932b7042';
import { count, element, inside, quantity, scrollableTable } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { directorySummary, fileDetails } from './viewer-file-aside.js?v=c15026e7947bb1a6653d672dbfa1924e1db028ff8fceb0f77b18b138693dff28';
import { formatQuery, matches, parseQuery } from './viewer-filter.js?v=a163f40b40bc7cd4005578b3946baee5b1f150dc838fdff75f2cf689786ee3b6';
import { pageSize } from './viewer-inspection.js?v=2843756cda160d50b0ab8b1fb0b01fb89800f18deaddc7bf1864a4ffe091ec6f';
import { renderLanguages } from './viewer-language-bar.js?v=680494e4f50476cee75c08262530a4e17c687414809a60284f67f957de491ec6';
import { breadcrumbs, splitView } from './viewer-layout.js?v=a52ee0f5e96a8b61d0286adf5484fb11b782fba4a03136eec43d2f83b0f6948c';
import { findingIndex } from './viewer-locations.js?v=4ec8e32abae63e505a22dc0fb190d7f0738ae1affd2f982cb18a7c737a5dcea2';
import { queryField } from './viewer-query-field.js?v=05bef8e989ae7f9782108954481acaa56bd7cceaa7d37feb6f5a3654f207a894';
import { suggest } from './viewer-suggest.js?v=29c7d7a3eddd51e25da43080f311f34c7f9486c97dec944617c78cf5bc23cb96';
import { markSort, metricsRow, sortableTable, unreadRow } from './viewer-table-cells.js?v=5dd49f39bb0a719e19f84235095c3a865e220f9e6fffe5c5bf488f16f42a8c1b';
import { componentRows, entryRange, filteredFolderRows, folderRows, foldUnread, isGroup, listSummary, notInComponent, sortRows } from './viewer-table-rows.js?v=81173f35f7dab4881cecac70dd9765491bcc115218742c1c9ee9ccbc31f16dfe';
import { aggregate, componentIndex, unreadFolders } from './viewer-totals.js?v=5607b7587b8db81a301817b6b647763a8cd1e5c03bbb12a0ef42d261d457e5c5';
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
