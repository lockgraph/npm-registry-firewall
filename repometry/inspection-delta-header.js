import { inspectionPagesSchema } from './inspection-pages.js?v=a4b2a9fe5832a7758ea71d8ec469bb047e9ae899e2553f5223ef22434d238d24';
import { inspectionPathRoute } from './inspection-path-index.js?v=62f3d211838d35b6bef4e5189bc6a74eab1756edba9028e1e9ef4bc0a1216af0';
import { inspectionRowsRoute } from './inspection-parts.js?v=50c5a38a634b0a83c4f11ac210d5d0258de0e5301c1e4c2af736f13bb639ac77';
import { isInspectionPathKey, isInspectionRecord } from './inspection-records.js?v=f976b44ce9ca1cb6b487a16b865f52898aea1baa4ce5b2ec5a4a97dd7814014d';
export const inspectionDeltaSchema = 'urn:repometry:schema:viewer-inspection:5';
const schemas = {
    'urn:repometry:schema:viewer-inspection:2': 2,
    'urn:repometry:schema:viewer-inspection:3': 3,
    'urn:repometry:schema:viewer-inspection:4': 4,
    [inspectionDeltaSchema]: 5,
};
export const maxInspectionLinks = 16;
export const inspectionRoute = /^(details|inspection)\/([a-f0-9]{40}|[a-f0-9]{64})-([a-f0-9]{64})\.json$/;
export function parseInspectionFile(path, file) {
    const route = inspectionRoute.exec(path);
    if (!route || !isInspectionRecord(file))
        throw new Error('Invalid inspection asset');
    if (typeof file.sha !== 'string' || file.sha !== route[2] || typeof file.index !== 'string' || !isInspectionRecord(file.set)) {
        throw new Error('Invalid inspection asset');
    }
    const { sha, index, set, chain, drop } = file;
    const version = typeof file.schema === 'string' && Object.hasOwn(schemas, file.schema) ? schemas[file.schema] : undefined;
    if (version === undefined)
        throw new Error('Invalid inspection schema');
    const detail = route[1] === 'details';
    if (detail && !inspectionPathRoute.test(index))
        throw new Error('Invalid inspection index reference');
    const parts = parseParts(file.parts, set, version, detail, chain);
    if (chain === undefined && drop === undefined)
        return { sha, index, set, version, ...(parts === undefined ? {} : { parts }) };
    if (!detail)
        throw new Error('Invalid inspection change');
    return { sha, index, set, version, ...parseChange(path, chain, drop) };
}
function parseParts(parts, records, version, detail, chain) {
    if (parts === undefined)
        return undefined;
    if (version < 5 || !detail || chain !== undefined)
        throw new Error('Invalid inspection parts');
    if (!Array.isArray(parts) || parts.length === 0 || !parts.every(isPartsRoute))
        throw new Error('Invalid inspection parts');
    if (new Set(parts).size !== parts.length || Object.keys(records).some(isInspectionPathKey))
        throw new Error('Invalid inspection parts');
    return parts;
}
function isPartsRoute(path) {
    return typeof path === 'string' && inspectionRowsRoute.test(path);
}
function parseChange(path, chain, drop) {
    if (!Array.isArray(chain) || chain.length === 0 || chain.length > maxInspectionLinks)
        throw new Error('Invalid inspection change');
    if (!chain.every(isChangeRoute) || !Array.isArray(drop) || !drop.every((key) => typeof key === 'string')
        || new Set(drop).size !== drop.length) {
        throw new Error('Invalid inspection change');
    }
    if (new Set([path, ...chain]).size !== chain.length + 1)
        throw new Error('Circular inspection changes');
    return { chain, drop };
}
function isChangeRoute(path) {
    return typeof path === 'string' && path.startsWith('details/') && inspectionRoute.test(path);
}
const pageName = /^[a-f0-9]{64}$/;
/** A header with its one page inline, under the route of the commit it describes. */
export function isInlineHeader(header, route) {
    if (header.schema !== inspectionPagesSchema || route[1] !== 'inspection' || route[2] !== header.sha)
        return false;
    return typeof header.sha === 'string' && typeof header.index === 'string' && typeof header.inline === 'string';
}
/** A header that lists its pages: each cursor names a page and how many of its events apply. */
export function readPagesHeader(header, route, indexRoute) {
    const { sha, index, pages } = header;
    if (route[1] !== 'details' || route[2] !== sha || typeof sha !== 'string' || typeof index !== 'string' || !indexRoute.test(index)) {
        throw new Error('Invalid inspection pages');
    }
    if (!Array.isArray(pages) || pages.length > 17)
        throw new Error('Invalid inspection pages');
    return { sha, index, cursors: pages.map(readCursor) };
}
function readCursor(cursor) {
    if (!Array.isArray(cursor) || cursor.length !== 2 || typeof cursor[0] !== 'string'
        || !pageName.test(cursor[0]) || !Number.isInteger(cursor[1]))
        throw new Error('Invalid inspection cursor');
    return [cursor[0], Number(cursor[1])];
}
/** Every ancestor shares the index and version of the file, and lists the links before its own. */
export function checkInspectionChain(file, ancestors) {
    const chain = file.chain ?? [];
    for (const [position, ancestor] of ancestors.entries()) {
        if (ancestor.index !== file.index || ancestor.version !== file.version)
            throw new Error('Inspection index changed within a chain');
        const prefix = ancestor.chain ?? [];
        if (prefix.length !== position || prefix.some((link, index) => link !== chain[index])) {
            throw new Error('Inconsistent inspection change chain');
        }
    }
}
