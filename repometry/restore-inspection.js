import { restoreInspectionCoverage } from './inspection-coverage.js?v=01c5e82fa732838aa023a20fa67dc903f67cfa001447623a287a0d98fd42547a';
import { inspectionHotspots } from './inspection-hotspots.js?v=7b4f9e9012dfcb482aa8ca248a1f74833e6abd419797c270173347c595962e3e';
import { reconstructDirectories } from './directory-metrics.js?v=7d7d3ed050913141805be90b24ae8150df4181aa9d378589fe177378cd3e5454';
import { compareInspectionPaths } from './inspection-path-index.js?v=62f3d211838d35b6bef4e5189bc6a74eab1756edba9028e1e9ef4bc0a1216af0';
import { isInspectionPathKey, isInspectionRecord, orderInspectionFunctions } from './inspection-record-format.js?v=749573af85aa42eb1837c6931918b70a24886b6929069cf60642faa41821ec98';
import { legacyRows, linkedRows } from './inspection-record-order.js?v=c1a35234e93def60a5bad6c54f25709b8196f98279b8a8d25854a0141fd6c2b2';
export function restoreInspection(sha, records, paths, version) {
    const derive = version >= 3;
    const linked = version >= 5;
    const { files, directories: storedDirectories, updates, functions, coverage, findings, diagnostics, diagnosticRuns, findingRuns, metricSections, inspectionSections } = collectRecords(records, paths, version);
    files.sort((left, right) => compareInspectionPaths(left.path, right.path));
    const directories = derive
        ? restoreDirectories(files, records['metrics.catalog'], updates)
        : storedDirectories;
    directories.sort((left, right) => compareInspectionPaths(left.path, right.path));
    functions.sort(orderInspectionFunctions);
    if (linked && inspectionSections.some(([name]) => name === 'diagnostics'))
        throw new Error('Invalid inspection diagnostics section');
    const sections = Object.fromEntries(inspectionSections);
    const metrics = { ...Object.fromEntries(metricSections), files, directories, hotspots: inspectionHotspots(files) };
    if (linked && records.findings === undefined && (findings.size || findingRuns.size))
        throw new Error('Invalid inspection finding order');
    const inspection = { ...sections, metrics, functions,
        diagnostics: linked
            ? linkedRows(records.diagnostics, diagnostics, diagnosticRuns).map(([position, row]) => position === -1 ? row : { ...row, path: paths.path(position) })
            : restoreDiagnostics(sections.diagnostics, paths),
        ...(sections.licenseInputs === undefined ? {} : { licenseInputs: sections.licenseInputs.map(row => ({ ...row, path: paths.path(row.path) })) }),
        ...(sections.components === undefined ? {} : { components: sections.components.map(row => restoreComponent(row, paths)) }),
        ...(records.coverage === true ? { lineCoverage: Object.fromEntries(coverage) } : {}),
        ...(records.findings === undefined ? {} : { findings: linked
                ? linkedRows(records.findings, findings, findingRuns).map(([position, row]) => restoreFinding(position, row, paths))
                : legacyRows(records.findings, findings, (position, row) => restoreFinding(position, row, paths)) }),
    };
    return { schema: 'urn:repometry:schema:viewer-inspection:1', sha,
        ...(records.context === undefined ? {} : { context: records.context }), inspection };
}
function collectRecords(records, paths, version) {
    const files = [];
    const directories = [];
    const updates = new Map();
    const functions = [];
    const coverage = [];
    const findings = new Map();
    const diagnostics = new Map();
    const diagnosticRuns = new Map();
    const findingRuns = new Map();
    const metricSections = [];
    const inspectionSections = [];
    for (const [key, value] of Object.entries(records)) {
        if (key.startsWith('metrics.'))
            metricSections.push([key.slice('metrics.'.length), value]);
        else if (key.startsWith('inspection.'))
            inspectionSections.push([key.slice('inspection.'.length), value]);
        else if (isInspectionPathKey(key))
            collectPath(Number(key), value);
    }
    return { files, directories, updates, functions, coverage, findings, diagnostics, diagnosticRuns, findingRuns,
        metricSections, inspectionSections };
    function collectPath(position, value) {
        if (!isInspectionRecord(value))
            throw new Error('Invalid inspection path record');
        const row = value;
        if (row.d !== undefined)
            collectDirectory(position, row.d);
        if (row.m !== undefined)
            files.push({ ...row.m, path: paths.path(position) });
        if (row.f !== undefined) {
            const path = paths.path(position);
            for (const [name, line, complexity] of row.f)
                functions.push({ path, name, line, complexity });
        }
        if (row.x !== undefined)
            findings.set(position, row.x);
        if (row.c !== undefined)
            coverage.push([paths.path(position), version >= 4 ? restoreInspectionCoverage(row.c) : row.c]);
        collectOrder(position, row);
    }
    function collectOrder(position, row) {
        if (version < 5 && (row.g !== undefined || row.go !== undefined || row.xo !== undefined))
            throw new Error('Invalid inspection path field');
        if (row.g !== undefined)
            diagnostics.set(position, row.g);
        if (row.go !== undefined)
            diagnosticRuns.set(position, row.go);
        if (row.xo !== undefined)
            findingRuns.set(position, row.xo);
    }
    function collectDirectory(position, row) {
        const path = paths.path(position, true);
        if (version >= 3)
            updates.set(path, directoryOverride(row));
        else
            directories.push({ ...row, path });
    }
}
function directoryOverride(value) {
    if (!isInspectionRecord(value) || !isInspectionRecord(value.values)
        || (value.removed !== undefined && (!Array.isArray(value.removed) || !value.removed.every(key => typeof key === 'string')))) {
        throw new Error('Invalid inspection directory override');
    }
    return value;
}
function restoreDirectories(files, catalog, updates) {
    const directories = reconstructDirectories(files, catalog);
    for (const [path, { values, removed }] of updates) {
        const combined = { ...directories.get(path), ...values, path };
        for (const key of removed ?? [])
            Reflect.deleteProperty(combined, key);
        directories.set(path, combined);
    }
    return [...directories.values()];
}
function restoreDiagnostics(rows, paths) {
    if (!Array.isArray(rows))
        throw new Error('Invalid inspection diagnostics');
    return rows.map(({ path, ...row }) => path === undefined ? row : { ...row, path: paths.path(path) });
}
function restoreComponent({ component, paths: members }, paths) {
    return { component, paths: members.map(id => paths.path(id)) };
}
function restoreFinding(position, { related, ...row }, paths) {
    return { ...row, ...(position === -1 ? {} : { path: paths.path(position) }),
        ...(related === undefined ? {} : { related: related.map(location => ({ ...location, path: paths.path(location.path) })) }) };
}
