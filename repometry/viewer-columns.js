import { dismissible } from './viewer-controls.js?v=058a7be7e7b5b397b8cca467b6767fde54971da4e7a3cbc8d2cc7c04932b7042';
import { count, element } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { coverageRatio, coverageText, duplicationRatio, duplicationText, effortText } from './viewer-file-figures.js?v=ac51e95585d01ac12a70454eebba1a60772553b278482f4ad87fe9372f961ce2';
import { sized } from './viewer-languages.js?v=322e9b37114beb782ab550774d2206d3e34448faabce918c8c19d9b22cb27551';
import { coverageKinds, localValue, measured } from './viewer-inspection.js?v=7be4e79f12d6321536cba117a7232adfa03928a89f4b8603ccb323414ab45129';
import { firstSortAscending, format } from './viewer-metric-format.js?v=dcbe32262f1433d733b28cc908ce6b99b5ec59a5cb7d6222108e793d9f8da35e';
import { labelOf, pluginMetrics, size } from './viewer-metrics.js?v=419464a44224c972449c2a7f826a0f5718dbec82425b8b7f0453978fb94ea77c';
/** A column of counts, shown with a dash where the file has none. */
function counted(label, read, extra = {}) {
    return { label, value: entry => read(entry) ?? null, display: entry => count(read(entry)), present: entry => read(entry) != null, ...extra };
}
/** Offered where the folder's totals have this quality measure. */
function hasQuality(key) {
    return directory => directory?.quality?.[key] !== undefined;
}
const hidden = () => false;
const builtinColumns = [
    { label: 'Path', value: entry => entry.path, display: entry => entry.path },
    counted(labelOf('code-lines'), entry => entry.quality?.codeLines, { available: hasQuality('codeLines') }),
    // Ignored files have physical lines only: where there are some and no sizes, the language bar weighs in physical
    // lines, and this column shows the numbers behind it. With sizes, the Size column does.
    counted(labelOf('lines'), entry => entry.lines, { defaultVisible: (directory, scope) => (scope.ignored && !scope.sized) || !hasQuality('codeLines')(directory) }),
    { label: 'Size', value: entry => entry.bytes ?? null, display: entry => size(entry.bytes),
        available: directory => directory?.bytes !== undefined, defaultVisible: (_, scope) => scope.sized },
    counted('Functions', entry => entry.functions, { defaultVisible: hidden }),
    // A file measured without functions has no peak, and is measured all the same.
    counted(labelOf('complexity'), entry => entry.complexity?.maximum, { present: entry => entry.complexity != null }),
    counted(labelOf('cognitive'), entry => entry.quality?.cognitiveComplexity, { available: hasQuality('cognitiveComplexity') }),
    { label: labelOf('coverage'), value: coverageRatio, display: coverageText, available: directory => !directory || coverageRatio(directory) !== null },
    { label: 'Duplication', value: duplicationRatio, display: duplicationText, available: hasQuality('duplication'),
        present: entry => entry.quality?.duplication !== undefined },
    { label: labelOf('effort'), value: entry => entry.quality?.maintainability?.effortMinutes ?? null,
        display: entry => effortText(entry.quality?.maintainability?.effortMinutes), available: hasQuality('maintainability'),
        present: entry => entry.quality?.maintainability !== undefined },
    counted('Git changes', entry => entry.quality?.churn, { available: hasQuality('churn'), defaultVisible: hidden }),
    counted('Diagnostics', entry => entry.diagnosticCount, { defaultVisible: hidden }),
];
/** Registry metrics as Metrics columns, in the order the history lists them. */
function pluginColumns(specs) {
    return specs.map(spec => ({
        label: spec.short,
        value: entry => localValue(entry, spec),
        display: entry => format(spec, localValue(entry, spec)),
        available: () => measured(spec.descriptor),
        defaultVisible: () => spec.column,
        ascending: firstSortAscending(spec),
        // A ratio is no sum: a file without branches has no branch coverage, and the folder's ratio is complete.
        ...spec.descriptor.unit === 'ratio' ? {} : { present: (entry) => localValue(entry, spec) !== null },
    }));
}
/**
 * The table's columns. The other coverage kinds sit beside line coverage; every other registry metric follows
 * Repometry's own columns, except the counts a ratio is made of, which read through the ratio as line coverage's do.
 */
export function tableColumns() {
    const kinds = coverageKinds();
    const afterCoverage = builtinColumns.findIndex(column => column.label === labelOf('coverage')) + 1;
    const others = pluginMetrics().filter(spec => spec.descriptor.scope === 'file' && !spec.ratioPart && !kinds.includes(spec));
    return [builtinColumns[0], ...builtinColumns.slice(1, afterCoverage), ...pluginColumns(kinds), ...builtinColumns.slice(afterCoverage),
        ...pluginColumns(others)];
}
/** The Columns dropdown, empty: its toggles go in the list it returns. */
export function columnsDropdown() {
    const menu = element('details', 'fx-columns');
    const toggles = element('div', 'fx-column-toggles');
    menu.append(element('summary', '', 'Columns'), toggles);
    dismissible(menu);
    return { menu, toggles };
}
/** A column's checkbox in the Columns menu; a column nothing here can fill is left out of the menu by its caller. */
export function columnToggle(name, checked, change) {
    const label = element('label', 'fx-column-toggle', name);
    const toggle = element('input');
    toggle.type = 'checkbox';
    toggle.checked = checked;
    toggle.addEventListener('change', () => change(toggle.checked));
    label.prepend(toggle);
    return { label, toggle };
}
/**
 * The Columns menu: a checkbox per column the scope can show, each remembered once changed. The path always shows;
 * a sort by a column that is hidden falls back to it.
 */
export function columnMenu(columns, settings, scope, change) {
    const { menu, toggles } = columnsDropdown();
    const isVisible = (index) => index === 0 || Boolean(toggles.querySelector(`[value="${index}"]`)?.checked);
    const keepSort = () => {
        if (isVisible(settings.sort))
            return;
        settings.sort = 0;
        settings.ascending = true;
    };
    const opens = { ignored: scope.files.some(entry => entry.analysed === false), sized: sized(scope.files) };
    columns.forEach((column, index) => {
        if (index === 0 || column.available?.(scope.totals) === false)
            return;
        const { label, toggle } = columnToggle(column.label, settings.columns.get(index) ?? column.defaultVisible?.(scope.totals, opens) ?? true, checked => {
            settings.columns.set(index, checked);
            keepSort();
            change();
        });
        toggle.value = String(index);
        toggles.append(label);
    });
    keepSort();
    return { menu, isVisible };
}
