import { usePluginMeasures } from './viewer-filter.js?v=bb8e924bfc0a221173ad7c4ea86838ba6922697d1dcaf5d9f599b8d1ac5606cf';
import { useLanguages } from './viewer-languages.js?v=322e9b37114beb782ab550774d2206d3e34448faabce918c8c19d9b22cb27551';
import { catalogIndex, entryValue } from './viewer-metric-registry.js?v=aa072f13eb819d5391e8cba0c84b81a1dc0e4f9ecb34e1d752a5e6c9a1026d18';
import { extendCatalog, pluginMetrics } from './viewer-metrics.js?v=419464a44224c972449c2a7f826a0f5718dbec82425b8b7f0453978fb94ea77c';
/** How many rows a page of any list holds. */
export const pageSize = 50;
/** The inspection's own catalog: its file and folder values are indexed by it, not by the history's. */
let local = { catalog: undefined, index: new Map() };
export function useDetails(details) {
    const catalog = details.metrics.catalog;
    extendCatalog(catalog);
    useLanguages(details.metrics);
    local = { catalog, index: catalogIndex(catalog) };
    usePluginMeasures(measuredFileMetrics().map(spec => [spec.key, {
            label: spec.label, percent: spec.descriptor.unit === 'ratio', minutes: spec.descriptor.unit === 'minutes',
            read: (entry) => localValue(entry, spec),
        }]));
}
export function localCatalog() {
    return local.catalog;
}
/** A file's or a folder's value of a registry metric, read through this inspection's catalog. */
export function localValue(entry, spec) {
    return entryValue(local.index, entry, spec);
}
/** Whether this inspection ran the metric: a ratio ran where its denominator did. */
export function measured(descriptor) {
    return local.index.has(descriptor.ratio?.over ?? descriptor.id);
}
/** Registry metrics of files that this inspection ran. */
export function measuredFileMetrics() {
    return pluginMetrics().filter(spec => spec.descriptor.scope === 'file' && measured(spec.descriptor));
}
/** Coverage kinds beside line coverage (branches, functions), where the coverage report has them. */
export function coverageKinds() {
    return pluginMetrics().filter(spec => spec.plugin === 'repometry' && spec.group === 'Coverage' && spec.descriptor.unit === 'ratio'
        && spec.descriptor.scope === 'file');
}
