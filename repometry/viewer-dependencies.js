import { columnsDropdown, columnToggle } from './viewer-columns.js?v=95a68093ee622fefc9cef87ce3c24b895e1e0d7bbf7eb75201445fb172574f85';
import { multiChoice, pager, searchField, segmented } from './viewer-controls.js?v=058a7be7e7b5b397b8cca467b6767fde54971da4e7a3cbc8d2cc7c04932b7042';
import { offersAdvisories } from './viewer-advisory-rows.js?v=c7ab1e0405a3c4785c5d9fb539a2a9a1275d0d3671591633e3af1cc63b39a2ea';
import { advisoriesView, viewSwitch } from './viewer-dependency-advisories.js?v=823d812ba6c80b0bfba7ebb1210fe11de57cbda5cddb3465c87c23b319fb5c51';
import { emptyDependencies, packagePanel, totalsPanel } from './viewer-dependency-aside.js?v=051f075d2eaf630b436f40c334b404b1af21e8a261893e03192cc68a8aaf72df';
import { dependencyColumns } from './viewer-dependency-cells.js?v=716800d791a45a57c702f555261dc07edcac9735fbf3513de85b84f15d00b435';
import { dependencyRows, ecosystemOf, filterRows, findRow, groupOptions, groupsLabel, packageRoute, recordsDirect, showOptions, unlabelled } from './viewer-dependency-rows.js?v=d4580ce53f81335d4d11d65ebf0900ad1043f6357dd9675ddf6523e523321e9d';
import { collator, compareValues, count, element, link, quantity, scrollableTable } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { pageSize } from './viewer-inspection.js?v=7be4e79f12d6321536cba117a7232adfa03928a89f4b8603ccb323414ab45129';
import { splitView } from './viewer-layout.js?v=a52ee0f5e96a8b61d0286adf5484fb11b782fba4a03136eec43d2f83b0f6948c';
import { markSort, sortableTable, spokenList } from './viewer-table-cells.js?v=c6a978c1a2e2dc9f6cc3d941f9d34aa6bbbf1bbcf12ede96a8701a8d7ec9e305';
/**
 * The reader's choices while the viewer stays open, from commit to commit: the sort, the columns and the groups.
 * They stay out of the URL and out of storage, as the Metrics page's columns do.
 */
const settings = { sort: 0, ascending: true, columns: new Map(), groups: new Set() };
/** Each inspection's rows, made once: the inventory may be shared, the findings are the inspection's own. */
const rowCache = new WeakMap();
function rowsOf(details, inventory) {
    const known = rowCache.get(details);
    if (known?.inventory === inventory)
        return known.rows;
    const rows = dependencyRows(inventory, details.findings);
    rowCache.set(details, { inventory, rows });
    return rows;
}
/** A package's name as the Metrics list names a file: the scope as context, the name as the subject. */
function packageLabel(name) {
    const label = element('span', 'fx-entry-label');
    const slash = name.lastIndexOf('/');
    if (slash > 0)
        label.append(element('span', 'fx-entry-folder', name.slice(0, slash + 1)));
    label.append(element('span', 'fx-entry-name', name.slice(slash + 1)));
    return label;
}
function tableRow(row, { columns, shown, lockfileUnderName }, target, selected) {
    const result = element('tr');
    const name = element('th', 'fx-path-column');
    name.scope = 'row';
    const anchor = link(target, '', 'fx-entry');
    anchor.append(packageLabel(row.item.name));
    if (selected) {
        anchor.setAttribute('aria-current', 'true');
        result.dataset.selected = '';
    }
    name.append(anchor);
    // A lockfile fact shows as a tag on the name only while its own column is off.
    for (const column of columns) {
        const tag = !shown.includes(column) && column.tag?.(row);
        if (tag)
            name.append(element('span', 'fx-entry-tag', tag));
    }
    if (lockfileUnderName)
        name.append(element('span', 'deps-name-lockfile', row.input.path));
    result.append(name, ...shown.map(column => {
        const cell = element('td', column.numeric ? 'numeric' : '');
        cell.append(column.cell(row));
        return cell;
    }));
    return result;
}
/** The groups filter: the Issues page's dropdown, a section per lockfile, since each package manager has its own labels. */
function groupFilter(inventory, change) {
    const options = groupOptions(inventory.inputs);
    const several = inventory.inputs.length > 1;
    const byKey = new Map(options.map(option => [option.key, option]));
    const entries = inventory.inputs.flatMap(input => {
        const own = options.filter(option => option.input === input).map(option => [option.key, option.label || unlabelled, option.count]);
        if (!several || !own.length)
            return own;
        const head = element('div', 'deps-groups-head');
        const ecosystem = ecosystemOf(input);
        head.append(element('code', '', input.path), ...ecosystem ? [element('span', '', ecosystem)] : []);
        return [head, ...own];
    });
    const filter = multiChoice({ text: 'Groups', all: 'All groups', plural: 'groups',
        label: values => groupsLabel(values.map(key => byKey.get(key)), several) }, entries, () => {
        settings.groups = filter.values;
        change();
    }, settings.groups);
    filter.element.classList.add('deps-groups');
    return filter;
}
/**
 * The note under the table: the lockfiles this inspection has no dependency links for. It states the inspection, never
 * the format, since an inspection made before the links were read looks the same as a lockfile without them.
 */
function linksNote(inventory) {
    const unlinked = inventory.inputs.filter(input => input.packages.length && !input.facts.includes('edges')).map(input => input.path);
    return unlinked.length ? `This inspection has no dependency links for ${spokenList(unlinked)}.` : '';
}
/**
 * What the inputs without packages say: a lockfile Repometry found but cannot read lists nothing, which is not the same
 * as a lockfile that lists no packages.
 */
function unlistedNote(inventory) {
    const empty = inventory.inputs.filter(input => !input.packages.length);
    const unread = empty.filter(input => input.unverified).map(input => input.path);
    const none = empty.filter(input => !input.unverified).map(input => input.path);
    return [
        unread.length ? `Repometry does not read ${spokenList(unread)} yet, so ${unread.length > 1 ? 'their' : 'its'} packages are not listed.` : '',
        none.length ? `${spokenList(none)} ${none.length > 1 ? 'list' : 'lists'} no packages.` : '',
    ].filter(Boolean).join(' ');
}
/** How many packages the filters leave, and which of them this page of the list shows. */
function resultText(listed, total, first, visible) {
    if (!listed)
        return 'No packages match these filters.';
    if (listed > pageSize)
        return `${count(first + 1)}–${count(first + visible)} of ${quantity(listed, 'package')}`;
    return listed === total ? quantity(listed, 'package') : `${quantity(listed, 'package')} of ${count(total)}`;
}
/**
 * The Dependencies page for an inspection's inventory; links keep the page's commit. The summary's counts at the commit
 * say whether its advisories were checked, which the totals' note reports and which offers the Advisories view.
 */
export function dependenciesView(details, inventory, route, links, counts) {
    const view = element('div', 'fx-view');
    if (!inventory.inputs.length) {
        view.append(emptyDependencies(counts));
        return view;
    }
    const rows = rowsOf(details, inventory);
    // Without a package there is nothing to filter, sort or open: the page says why the list is empty instead.
    if (!rows.length) {
        view.append(emptyDependencies(counts, unlistedNote(inventory)));
        return view;
    }
    // The Advisories view exists only where the advisories were checked and some package has one.
    const advisories = offersAdvisories(counts, inventory);
    if (advisories && route.view === 'advisories') {
        view.append(advisoriesView(rows, inventory, route.query ?? '', links, counts));
        return view;
    }
    const directKnown = inventory.inputs.some(recordsDirect);
    const state = { query: route.query ?? '', show: route.show === 'direct' && !directKnown ? undefined : route.show };
    const selected = findRow(rows, route.package, route.lockfile, route.line);
    const pageLink = (options = {}) => links({ page: 'dependencies', query: state.query.trim(), show: state.show, ...options });
    const rowLink = (row) => pageLink(packageRoute(rows, row));
    const { split, main, showAside } = splitView();
    view.append(split);
    const search = searchField('Filter packages', 'Filter by package, version or license');
    search.label.classList.add('fx-field-bare');
    search.input.value = state.query;
    // Without a lockfile that records directness there is no Direct segment; the note under the table says why.
    const modes = segmented('Show', showOptions(inventory.inputs), state.show ?? '', value => {
        state.show = (value || undefined);
        restart();
    });
    const groups = groupFilter(inventory, () => restart());
    const columns = dependencyColumns(inventory.inputs, advisories ? row => links({ page: 'dependencies', view: 'advisories', query: row.item.name }) : undefined);
    const isShown = (column) => settings.columns.get(column.id) ?? column.on;
    const { menu, toggles } = columnsDropdown();
    for (const column of columns) {
        toggles.append(columnToggle(column.label, isShown(column), checked => {
            settings.columns.set(column.id, checked);
            if (!checked && settings.sort === columns.indexOf(column) + 1)
                settings.sort = 0;
            refresh();
        }).label);
    }
    const tools = element('div', 'fx-tools fx-metrics-tools');
    tools.append(...advisories ? [viewSwitch(false, links)] : [], search.label, modes, groups.element, menu);
    const table = sortableTable([{ label: 'Package' }, ...columns.map(column => ({ label: column.label, numeric: column.numeric ?? false, ascending: true }))], settings, () => {
        pages.page = 0;
        refresh();
    });
    const tableWrap = scrollableTable(table.table, 'Dependencies');
    const pages = pager('Package pages', refresh);
    const note = element('p', 'fx-note', [unlistedNote(inventory), linksNote(inventory)].filter(Boolean).join(' '));
    note.hidden = !note.textContent;
    main.append(tools, tableWrap, pages.footer(), note);
    function restart() {
        pages.page = 0;
        // The URL follows the search and the view, without a new history entry per keystroke.
        history.replaceState(history.state, '', pageLink(selected ? packageRoute(rows, selected) : {}));
        refresh();
    }
    function sorted(list) {
        const column = columns[settings.sort - 1];
        if (!column)
            return settings.ascending ? list : list.reverse();
        const direction = settings.ascending ? 1 : -1;
        return list.sort((a, b) => compareValues(column.sort(a), column.sort(b)) * direction || collator.compare(a.item.name, b.item.name));
    }
    function listed() {
        return sorted(filterRows(rows, { show: state.show, query: state.query, groups: settings.groups }));
    }
    function refresh() {
        const list = listed();
        const shown = columns.filter(isShown);
        markSort(table.headers, index => index === 0 || isShown(columns[index - 1]), settings);
        const visible = pages.slice(list, pageSize);
        const first = pages.page * pageSize;
        const layout = { columns, shown, lockfileUnderName: inventory.inputs.length > 1 && !shown.some(column => column.id === 'lockfile') };
        table.body.replaceChildren(...visible.map(row => tableRow(row, layout, rowLink(row), row === selected)));
        pages.result.textContent = resultText(list.length, rows.length, first, visible.length);
        tableWrap.hidden = list.length === 0;
        showAside(selected ? packagePanel(selected, links, pageLink()) : totalsPanel(list, inventory.inputs, links, counts));
    }
    search.input.addEventListener('input', () => {
        state.query = search.input.value;
        restart();
    });
    // A chosen package opens on the page of the list that holds it.
    if (selected) {
        const index = listed().indexOf(selected);
        if (index > 0)
            pages.page = Math.floor(index / pageSize);
    }
    refresh();
    return view;
}
