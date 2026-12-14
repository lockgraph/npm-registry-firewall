import { packJson, unpackJson } from './compact-json.js?v=337a9c336078c6fa875b4149d5a4b0f879ec1c6c90127dd7e946f8d1223f22f6';
import { summarySchema } from './summary-model.js?v=1e3682ec4c1e5d727491683d526f81058f7e382b0eb43d3f8dfa5d1ab2321acd';
export const viewerSummarySchema = 'urn:repometry:schema:viewer-summary:2';
export const summaryBlockSize = 1000;
export const summaryBlockRoute = /^history\/[a-f0-9]{64}\.json$/;
export function validSummaryBlocks(paths, recent) {
    if (paths === undefined)
        return true;
    if (!(recent >= summaryBlockSize && recent < 2 * summaryBlockSize) || !Array.isArray(paths))
        return false;
    return paths.length > 0 && new Set(paths).size === paths.length && paths.every(isBlockPath);
}
function isBlockPath(path) {
    return typeof path === 'string' && summaryBlockRoute.test(path);
}
/** A full block of older history, which names no further blocks. */
function isHistoryBlock(block) {
    if (block?.schema !== summarySchema || block.blocks !== undefined || !Array.isArray(block.commits))
        return false;
    return block.commits.length === summaryBlockSize && (block.metrics === undefined || validMetrics(block.metrics));
}
function validMetrics(metrics) {
    return Array.isArray(metrics) && !metrics.some(metric => !metric || typeof metric.id !== 'string');
}
/** Read immutable blocks newest first, rejecting duplicates before any history is added. */
export async function readSummaryBlocks(summary, load) {
    const blocks = await Promise.all((summary.blocks ?? []).map(async (path) => {
        const block = decodeViewerSummary(await load(path));
        if (!isHistoryBlock(block))
            throw new Error('Invalid viewer history block');
        return block;
    }));
    const seen = new Set(summary.commits.map(row => row.sha));
    for (const block of blocks)
        for (const row of block.commits) {
            if (!row || typeof row.sha !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(row.sha) || !row.quality || seen.has(row.sha)) {
                throw new Error('Invalid viewer history commit');
            }
            seen.add(row.sha);
        }
    return blocks;
}
export function encodeViewerSummary({ commits, ...header }) {
    const authors = [];
    const indexes = new Map();
    const rows = commits.map(({ author, ...row }) => {
        if (author === undefined)
            return row;
        const { name } = author;
        let position = indexes.get(name);
        if (position === undefined) {
            position = authors.length;
            authors.push({ name });
            indexes.set(name, position);
        }
        return { ...row, author: position };
    });
    return packJson({ ...header, schema: viewerSummarySchema, authors, commits: rows });
}
export function decodeViewerSummary(value) {
    try {
        const data = unpackJson(value);
        if (!record(data))
            return data;
        if (data.schema !== viewerSummarySchema)
            return plainSummary(data);
        const { authors, commits, ...header } = data;
        if (!Array.isArray(authors) || !Array.isArray(commits) || !authors.every(author => record(author) && typeof author.name === 'string')) {
            return undefined;
        }
        const names = authors.map(({ name }) => ({ name }));
        const rows = commits.map(row => decodeAuthor(row, names));
        return rows.includes(undefined) ? undefined : { ...header, schema: summarySchema, commits: rows };
    }
    catch {
        return undefined;
    }
}
function plainSummary(data) {
    if (data.schema !== summarySchema || !Array.isArray(data.commits))
        return data;
    let commits;
    for (const [index, row] of data.commits.entries()) {
        if (!record(row) || !record(row.author) || typeof row.author.name !== 'string' || !Object.hasOwn(row.author, 'email'))
            continue;
        commits ??= data.commits.slice();
        commits[index] = { ...row, author: { name: row.author.name } };
    }
    return commits === undefined ? data : { ...data, commits };
}
function decodeAuthor(row, authors) {
    if (!record(row))
        return undefined;
    if (row.author === undefined)
        return row;
    if (typeof row.author !== 'number' || !Number.isSafeInteger(row.author) || row.author < 0 || row.author >= authors.length)
        return undefined;
    return { ...row, author: authors[row.author] };
}
function record(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
