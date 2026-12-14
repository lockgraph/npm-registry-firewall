// The Dependencies page's Advisories view: the known advisories as a table, each with the packages it affects, and their totals.
import { advisoryLink, withAdvisoryLinks } from './viewer-advisory-links.js?v=c7fb125a0bc590d20eede65f44ce93e81bdcc80ef1d1e27a9273845c1d81989a';
import { advisoryColumns, advisoryRows, chainText, filterAdvisories, packageVersion, sortAdvisories } from './viewer-advisory-rows.js?v=8218d7da7ae230c342d6926aedf72c8400f9e1f6f2a665b9bc1b56101f141482';
import { pager, searchField, segmented } from './viewer-controls.js?v=058a7be7e7b5b397b8cca467b6767fde54971da4e7a3cbc8d2cc7c04932b7042';
import { advisoryTotalsPanel } from './viewer-dependency-aside.js?v=de8b52adbf063e83e68e8f655469005ca4dd84f8e485097ceeb20835100a5a31';
import { levelState } from './viewer-dependency-cells.js?v=ddc103396e81b67d64c54a0c85b84a6599be2bf0daa6fa4b7b42053351700852';
import { packageRoute } from './viewer-dependency-rows.js?v=fec8a6a445fe0a6c33c3b332b6b12db664139e88b2c51ee7b4a171cbb6d955d2';
import { element, link, scrollableTable } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { pageSize } from './viewer-inspection.js?v=2843756cda160d50b0ab8b1fb0b01fb89800f18deaddc7bf1864a4ffe091ec6f';
import { tableSummary } from './viewer-profile-table.js?v=b041aa128ec17481b951060551b45c292b5d615375616944e98c12d29165fbfc';
import { splitView } from './viewer-layout.js?v=a52ee0f5e96a8b61d0286adf5484fb11b782fba4a03136eec43d2f83b0f6948c';
import { markSort, sortableTable } from './viewer-table-cells.js?v=5dd49f39bb0a719e19f84235095c3a865e220f9e6fffe5c5bf488f16f42a8c1b';
/** The reader's sort while the viewer stays open, by column, so it survives a commit whose table lacks a column. */
const settings = { sort: 'level', ascending: true };
/** The page's two views; a switch leaves the other view's search behind, since a CVE matches no package. */
export function viewSwitch(advisories, links) {
    return segmented('View', [['', 'Packages'], ['advisories', 'Advisories']], advisories ? 'advisories' : '', value => {
        location.hash = links({ page: 'dependencies', ...value ? { view: 'advisories' } : {} });
    });
}
/** One line per affected package, so the package, its chain and nothing else line up across the row. */
function lines(row, line) {
    return row.packages.map(item => {
        const result = line(item);
        result.classList.add('deps-advisory-line');
        return result;
    });
}
function cell(column, row, packageLink) {
    const { advisory } = row;
    if (column.id === 'advisory') {
        const head = element('th', 'fx-path-column');
        head.scope = 'row';
        head.append(advisoryLink(row.label, 'deps-advisory-link'));
        return head;
    }
    const result = element('td', column.numeric ? 'numeric' : '');
    if (column.id === 'level')
        result.append(levelState(advisory));
    else if (column.id === 'cvss')
        result.textContent = advisory.cvss === undefined ? '' : advisory.cvss.toFixed(1);
    else if (column.id === 'package') {
        result.append(...lines(row, item => {
            const anchor = link(packageLink(item), item.item.name, 'deps-advisory-package');
            if (item.item.version)
                anchor.append(element('span', 'deps-version', `@${item.item.version}`));
            anchor.title = packageVersion(item);
            return anchor;
        }));
    }
    else if (column.id === 'fixed')
        result.append(element('span', 'deps-advisory-fixed-in', advisory.fixed.join(', ')));
    else if (column.id === 'chain') {
        result.append(...lines(row, item => {
            const text = chainText(item);
            const chain = element('span', 'deps-advisory-chain', text ?? ' ');
            if (text)
                chain.title = text;
            return chain;
        }));
    }
    else {
        const summary = element('span', 'deps-advisory-text');
        summary.append(...withAdvisoryLinks(advisory.summary));
        result.append(summary);
    }
    return result;
}
/**
 * The Advisories view: one row per advisory, the most severe first, each linked to its own page and to the packages it
 * affects on the Packages view. The search filters by advisory, package or summary; the totals follow the rows in view.
 */
export function advisoriesView(rows, inventory, query, links, counts) {
    const all = advisoryRows(inventory, rows);
    const columns = advisoryColumns(all);
    const state = { query };
    const packageLink = (item) => links({ page: 'dependencies', ...packageRoute(rows, item) });
    const { split, main, showAside } = splitView();
    const search = searchField('Filter advisories', 'Filter by advisory, package or summary');
    search.label.classList.add('fx-field-bare');
    search.input.value = state.query;
    const tools = element('div', 'fx-tools fx-metrics-tools');
    tools.append(viewSwitch(true, links), search.label);
    // The table sorts by index; the reader's choice is kept by column, and falls back to the level where that column is absent.
    const sorting = { sort: Math.max(0, columns.findIndex(column => column.id === settings.sort)), ascending: settings.ascending };
    if (columns[sorting.sort].id !== settings.sort)
        Object.assign(sorting, { sort: 1, ascending: true });
    const table = sortableTable(columns.map(column => ({ label: column.label, numeric: column.numeric ?? false, ascending: column.ascending })), sorting, () => {
        settings.sort = columns[sorting.sort].id;
        settings.ascending = sorting.ascending;
        pages.page = 0;
        refresh();
    });
    table.table.classList.add('deps-advisory-table');
    const tableWrap = scrollableTable(table.table, 'Advisories');
    const pages = pager('Advisory pages', refresh);
    main.append(tools, tableWrap, pages.footer());
    function refresh() {
        const list = sortAdvisories(filterAdvisories(all, state.query), columns[sorting.sort].id, sorting.ascending);
        markSort(table.headers, () => true, sorting);
        const visible = pages.slice(list, pageSize);
        const first = pages.page * pageSize;
        table.body.replaceChildren(...visible.map(row => {
            const line = element('tr');
            line.append(...columns.map(column => cell(column, row, packageLink)));
            return line;
        }));
        pages.result.textContent = list.length ? tableSummary(['advisory', 'advisories'], list.length, all.length, first, visible.length)
            : 'No advisories match this filter.';
        tableWrap.hidden = list.length === 0;
        showAside(advisoryTotalsPanel(list, inventory.inputs, counts));
    }
    search.input.addEventListener('input', () => {
        state.query = search.input.value;
        pages.page = 0;
        // The URL follows the search, without a new history entry per keystroke.
        history.replaceState(history.state, '', links({ page: 'dependencies', view: 'advisories', query: state.query.trim() }));
        refresh();
    });
    refresh();
    return split;
}
