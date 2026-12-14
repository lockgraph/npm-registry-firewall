// An inspection's dependency inventory on the wire: one small index per inventory and content-addressed parts the
// indexes share. A part is a run of one lockfile's packages in line order, cut where a package name's hash says, so the
// cuts stay put from commit to commit and a lockfile change rewrites only the runs it touches. A part names no lockfile,
// no absolute line and no other part: the index places it, so the same run in another commit or lockfile is one file.
import { dependenciesSchema, dependencyFacts, localLicensesDependenciesSchema } from './inspection-details-model.js?v=031a336c2b5102fd1ef4f3ca9df332d599f21bfcc78c881da32130af5003c3cc';
import { byName, byPackage, dependencyIndexSchema } from './dependency-table-format.js?v=d0685679c1b273f397cb3b59a718fd690dc53a689e45c28fe599a2cbbbb99cef';
import { choice, decodeTargets, invalid, known, number, required, TableReader } from './dependency-table-reader.js?v=bebe9732848da26fa3fc0287dee41187aee6af41019d5869a44e3a82b2a52b59';
import { decodePart } from './decode-dependency-part.js?v=c19e66a2e232220bf95ab7ce69fef9ca0aa19c82bd782d75d9bcdd0bafd2d397';
export { dependencyIndexSchema, dependencyPartSchema } from './dependency-table-format.js?v=d0685679c1b273f397cb3b59a718fd690dc53a689e45c28fe599a2cbbbb99cef';
const partName = /^[a-f0-9]{64}$/;
const formats = ['cyclonedx', 'spdx'];
const advisoryLevels = ['critical', 'high', 'medium', 'low', 'unknown'];
/** The edges of one lockfile: each target resolved by name or by id, each node's targets in their recorded order. */
function resolveEdges(sourcesOf, roots, packages) {
    const names = new Map();
    const ids = new Set(roots);
    for (const { id, name } of packages) {
        if (id === undefined)
            continue;
        ids.add(id);
        names.set(name, names.has(name) ? null : id);
    }
    const resolve = (target) => {
        const id = target.startsWith(byName) ? names.get(target.slice(1)) : target.slice(1);
        return typeof id === 'string' && ids.has(id) ? id : invalid('edge target');
    };
    return sourcesOf.flatMap(([from, targets]) => targets.map(target => ({ from, to: resolve(target) })));
}
function validLinks(advisories, advisoryCount) {
    return advisories.length > 0 && advisories.every(value => value < advisoryCount) && new Set(advisories).size === advisories.length;
}
function validScore(score) {
    return !score || (/^(?:10|\d)\.\d$/.test(score) && Number(score) <= 10);
}
function decodeAdvisory(reader) {
    const [id, alias, level, score, summary, url, ...fixed] = reader.line();
    // A row too short to hold an alias and a score has no url either.
    if (!id || !level || !summary || !url?.startsWith('https://'))
        invalid('advisory row');
    if (!validScore(score) || fixed.some(version => !version))
        invalid('advisory row');
    return { id, ...known({ alias: alias || undefined }), level: choice(level, advisoryLevels, 'advisory level'),
        ...known({ cvss: score ? Number(score) : undefined }), summary, url, fixed };
}
function readGraph(reader, losses) {
    const graph = reader.rows('graph', () => reader.line(2));
    if (graph.length > 1 || (!graph.length && losses.length))
        invalid('graph');
    const [fields] = graph;
    if (fields === undefined)
        return undefined;
    const roots = reader.rows('roots', () => required(reader.line(1)[0], 'root'));
    const edges = reader.rows('root-edges', () => {
        const [position, ...targets] = reader.line();
        const from = roots[number(position ?? '', 'edge source')];
        return [from ?? invalid('edge source'), decodeTargets(targets, 'edge target')];
    });
    if (new Set(edges.map(([from]) => from)).size !== edges.length)
        invalid('edge source');
    return { format: required(fields[0], 'graph format'), ecosystem: required(fields[1], 'graph ecosystem'), roots, losses, edges };
}
function readInput(reader, advisoryCount) {
    if (reader.count('input') !== 1)
        invalid('input count');
    const [path, ecosystem, kind, unverified, osi, other, unknown] = reader.line(7);
    if (unverified !== '' && unverified !== '1')
        invalid('input verification');
    const format = kind === '' ? undefined : choice(kind, formats, 'import format');
    const facts = reader.rows('facts', () => choice(reader.line(1)[0], dependencyFacts, 'recorded fact'));
    if (new Set(facts).size !== facts.length)
        invalid('recorded facts');
    const losses = reader.rows('losses', () => required(reader.line(1)[0], 'loss'));
    const groups = reader.rows('group-counts', () => {
        const [name, count] = reader.line(2);
        return { name: required(name, 'group'), count: number(count, 'group count') };
    });
    const graph = readGraph(reader, losses);
    const parts = reader.rows('parts', () => {
        const [name, line] = reader.line(2);
        return [partName.test(name) ? name : invalid('part name'), number(line, 'part line')];
    });
    const seen = new Set();
    const advisoryLinks = reader.rows('advisory-links', () => {
        const [position, ...refs] = reader.line();
        const index = number(position ?? '', 'advisory package position');
        const advisories = refs.map(value => number(value, 'advisory position'));
        if (seen.has(index) || !validLinks(advisories, advisoryCount))
            invalid('advisory links');
        seen.add(index);
        return [index, advisories];
    });
    const licenseKinds = { osi: number(osi, 'license count'), other: number(other, 'license count'), unknown: number(unknown, 'license count') };
    return { path: required(path, 'input path'), ecosystem: required(ecosystem, 'ecosystem'),
        ...known({ format, unverified: unverified ? true : undefined }),
        groups, licenseKinds, facts, ...known({ graph }), parts, advisoryLinks };
}
function readIndex(text) {
    const reader = new TableReader(text, dependencyIndexSchema);
    const [schema] = reader.line(1);
    if (schema !== dependenciesSchema && schema !== localLicensesDependenciesSchema)
        invalid('schema');
    const advisories = reader.has('advisories') ? reader.rows('advisories', () => decodeAdvisory(reader)) : undefined;
    const inputs = reader.rows('inputs', () => readInput(reader, advisories?.length ?? 0));
    reader.end();
    return { schema, inputs, ...known({ advisories }) };
}
/** The packages of the parts the index lists, in its order, at the lines it places them, with their edges. */
function placeParts(names, part) {
    const packages = [];
    const edges = [];
    for (const [name, start] of names) {
        const { packages: rows, edges: links } = part(name);
        const offset = packages.length;
        placePackages(rows, start, packages);
        for (const [index, targets] of links)
            edges.push([packages[offset + index].id, targets]);
    }
    return { packages, edges };
}
function placePackages(rows, start, packages) {
    let end = start - 1;
    for (const { item, gap, length } of rows) {
        const line = end + 1 + gap;
        end = line + length - 1;
        if (line < 1 || !Number.isSafeInteger(end))
            invalid('line range');
        packages.push({ ...item, line, endLine: end });
    }
}
function decodeInput({ graph, parts, advisoryLinks, ...input }, part) {
    const { packages, edges } = placeParts(parts, part);
    const { osi, other, unknown } = input.licenseKinds;
    if (osi + other + unknown !== packages.length || input.groups.some(({ count }) => count > packages.length))
        invalid('input counts');
    if (graph === undefined && edges.length)
        invalid('graph');
    for (const [index, advisories] of advisoryLinks) {
        const item = packages[index];
        if (item === undefined)
            invalid('advisory links');
        packages[index] = { ...item, advisories };
    }
    const lockfile = graph && { format: graph.format, ecosystem: graph.ecosystem, roots: graph.roots,
        edges: resolveEdges([...graph.edges, ...edges], graph.roots, packages), losses: graph.losses };
    return { ...input, packages: packages.sort(byPackage), ...known({ lockfile }) };
}
/** The parts an index lists, each once, in the order it lists them: what a reader fetches before it decodes. */
export function dependencyParts(index) {
    return [...new Set(readIndex(index).inputs.flatMap(({ parts }) => parts.map(([name]) => name)))];
}
/** Decodes an index and its parts, by name, into the same package and graph model used by the viewer. */
export function decodeDependencyAsset(index, parts) {
    const { schema, advisories, inputs } = readIndex(index);
    const decoded = new Map();
    const part = (name) => {
        let value = decoded.get(name);
        if (value === undefined) {
            value = decodePart(parts.get(name) ?? invalid('part ' + name), schema);
            decoded.set(name, value);
        }
        return value;
    };
    return { schema, inputs: inputs.map(input => decodeInput(input, part)), ...known({ advisories }) };
}
