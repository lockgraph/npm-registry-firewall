const inspectionPathSchema = 'urn:repometry:schema:viewer-inspection-paths:1';
export const inspectionPathRoute = /^details\/paths-[a-f0-9]{64}\.txt$/;
const escapes = { '\\': '\\', t: '\t', n: '\n', r: '\r', '.': '.' };
const quoted = { '\\': '\\\\', '\t': '\\t', '\n': '\\n', '\r': '\\r' };
export function compareInspectionPaths(left, right) {
    return Number(left > right) - Number(left < right);
}
function quote(path) {
    return path.replace(/[\\\t\n\r]/g, character => quoted[character]).replace(/^\.\//, '\\./');
}
function unquote(path) {
    return path.replace(/\\(.)|\\$/g, (_, code) => {
        if (code === undefined || !Object.hasOwn(escapes, code))
            throw new Error('Invalid inspection path escape');
        return escapes[code];
    });
}
export class InspectionPathCollector {
    files = new Set();
    directories = new Set();
    add(inspection) {
        const { files, directories } = this;
        for (const row of inspection.metrics.files)
            files.add(row.path);
        for (const row of inspection.metrics.directories)
            directories.add(row.path);
        for (const row of inspection.functions)
            files.add(row.path);
        for (const row of inspection.diagnostics)
            if (row.path !== undefined)
                files.add(row.path);
        addFindingPaths(files, inspection.findings ?? []);
        for (const row of inspection.licenseInputs ?? [])
            files.add(row.path);
        for (const { paths } of inspection.components ?? [])
            for (const path of paths)
                files.add(path);
        for (const path of Object.keys(inspection.lineCoverage ?? {}))
            files.add(path);
    }
    snapshot() {
        return { files: this.files, directories: this.directories };
    }
    merge(paths) {
        for (const path of paths.files)
            this.files.add(path);
        for (const path of paths.directories)
            this.directories.add(path);
    }
    text() {
        return encodePaths(this.snapshot());
    }
}
function addFindingPaths(files, findings) {
    for (const row of findings) {
        if (row.path !== undefined)
            files.add(row.path);
        for (const location of row.related ?? [])
            files.add(location.path);
    }
}
export function inspectionPathIndex(assets) {
    const paths = new InspectionPathCollector();
    for (const { inspection } of assets)
        paths.add(inspection);
    return paths.text();
}
/** Directory lines and file lines share one sequence. Single children keep their complete path. */
function encodePaths({ files, directories }) {
    const children = new Map();
    for (const path of files) {
        const slash = path.lastIndexOf('/');
        if (slash < 1)
            continue;
        const directory = path.slice(0, slash);
        if (!directories.has(directory))
            continue;
        const names = children.get(directory) ?? [];
        names.push(path.slice(slash + 1));
        children.set(directory, names);
    }
    const entries = [...directories].map(path => ({ sort: path + '/', lines: ['./' + quote(path),
            ...((children.get(path)?.length ?? 0) > 1 ? children.get(path).sort(compareInspectionPaths).map(name => '\t' + quote(name)) : []),
        ] }));
    for (const path of files) {
        const slash = path.lastIndexOf('/');
        if (slash > 0 && (children.get(path.slice(0, slash))?.length ?? 0) > 1)
            continue;
        entries.push({ sort: path, lines: [quote(path)] });
    }
    entries.sort((left, right) => compareInspectionPaths(left.sort, right.sort));
    return [inspectionPathSchema, ...entries.flatMap(entry => entry.lines), ''].join('\n');
}
/** A directory line starts with "./" and a line under it with a tab; any other line holds a file's complete path. */
function rowPath(row, directory, child, parent) {
    if (directory)
        return unquote(row.slice(2));
    if (!child)
        return unquote(row);
    if (!parent)
        throw new Error('Invalid inspection path child');
    return parent + '/' + unquote(row.slice(1));
}
export class InspectionPaths {
    entries = [];
    files = new Map();
    directories = new Map();
    constructor(text) {
        const rows = text.split('\n');
        if (rows.shift() !== inspectionPathSchema || rows.pop() !== '' || text.includes('\r'))
            throw new Error('Invalid inspection path index');
        let parent;
        for (const row of rows) {
            const directory = row.startsWith('./');
            const child = row.startsWith('\t');
            const path = rowPath(row, directory, child, parent);
            if (directory)
                parent = path;
            else if (!child)
                parent = undefined;
            const ids = directory ? this.directories : this.files;
            // A directory line is never empty.
            if (!row || ids.has(path))
                throw new Error('Invalid duplicate or empty inspection path');
            ids.set(path, this.entries.length);
            this.entries.push({ path, directory });
        }
    }
    /** How many positions the index has. */
    get size() {
        return this.entries.length;
    }
    id(path, directory = false) {
        const index = (directory ? this.directories : this.files).get(path);
        if (index === undefined)
            throw new Error('Path is missing from the inspection index');
        return index;
    }
    path(index, directory = false) {
        const entry = Number.isSafeInteger(index) ? this.entries[index] : undefined;
        if (entry === undefined || entry.directory !== directory)
            throw new Error('Invalid inspection path position');
        return entry.path;
    }
}
