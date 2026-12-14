import { compactInspectionCoverage } from './inspection-coverage.js?v=01c5e82fa732838aa023a20fa67dc903f67cfa001447623a287a0d98fd42547a';
import { reconstructDirectories } from './directory-metrics.js?v=7d7d3ed050913141805be90b24ae8150df4181aa9d378589fe177378cd3e5454';
import { linkRuns } from './inspection-record-order.js?v=c1a35234e93def60a5bad6c54f25709b8196f98279b8a8d25854a0141fd6c2b2';
export { isInspectionPathKey, isInspectionRecord, orderInspectionFunctions } from './inspection-record-format.js?v=749573af85aa42eb1837c6931918b70a24886b6929069cf60642faa41821ec98';
export { restoreInspection } from './restore-inspection.js?v=c8609e279f0e4d461a70f85a85bc0d883701fb840b4e28d6ff241b73d41a3e55';
/**
 * Diagnostics and findings stay in their path's record, so a change carries only the paths it touches; position -1
 * holds the rows without a path. Their order across paths is a chain of runs: each path lists its runs in order, each
 * run names the path of the next one, and `diagnostics` and `findings` name the path of the first run.
 */
export function inspectionRecords({ context, inspection }, paths) {
    const { metrics, functions, findings, diagnostics, licenseInputs, components, lineCoverage, ...rest } = inspection;
    const { files, directories, hotspots: _, ...metricSections } = metrics;
    const records = {};
    addDefined(records, 'metrics.', metricSections);
    addDefined(records, 'inspection.', rest);
    if (context !== undefined)
        records.context = context;
    if (licenseInputs !== undefined)
        records['inspection.licenseInputs'] = licenseInputs.map(({ path, ...row }) => ({ ...row, path: paths.id(path) }));
    if (components !== undefined)
        records['inspection.components'] = components.map(({ component, paths: members }) => ({ component, paths: members.map(path => paths.id(path)) }));
    if (lineCoverage !== undefined)
        records.coverage = true;
    function at(position) {
        const stored = records[position];
        if (stored !== undefined)
            return stored;
        const row = {};
        records[position] = row;
        return row;
    }
    for (const { path, ...row } of files)
        at(paths.id(path)).m = row;
    const derived = reconstructDirectories(files, metrics.catalog);
    for (const { path, ...row } of directories) {
        const difference = directoryDifference(row, derived.get(path));
        if (difference)
            at(paths.id(path, true)).d = difference;
    }
    for (const { path, name, line, complexity } of functions)
        (at(paths.id(path)).f ??= []).push([name, line, complexity]);
    for (const [path, value] of Object.entries(lineCoverage ?? {}))
        at(paths.id(path)).c = compactInspectionCoverage(value);
    records.diagnostics = linkRuns(diagnostics.map(({ path, ...row }) => [path === undefined ? -1 : paths.id(path), row]), position => at(position).g ??= [], position => at(position).go ??= []);
    if (findings !== undefined) {
        records.findings = linkRuns(findings.map(({ path, related, ...row }) => {
            const locations = related?.map(({ path, ...location }) => ({ ...location, path: paths.id(path) }));
            return [path === undefined ? -1 : paths.id(path), { ...row, ...(locations === undefined ? {} : { related: locations }) }];
        }), position => at(position).x ??= [], position => at(position).xo ??= []);
    }
    return records;
}
function addDefined(records, prefix, values) {
    for (const [name, value] of Object.entries(values))
        if (value !== undefined)
            records[prefix + name] = value;
}
function directoryDifference(row, derived) {
    if (!derived)
        return { values: row };
    const { path: _, ...expected } = derived;
    const values = Object.fromEntries(Object.entries(row).filter(([key, value]) => value !== expected[key]
        && JSON.stringify(value) !== JSON.stringify(expected[key])));
    const removed = Object.keys(expected).filter(key => !Object.hasOwn(row, key));
    return Object.keys(values).length || removed.length ? { values, ...(removed.length ? { removed } : {}) } : undefined;
}
