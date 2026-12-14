// The viewer's data: the repository summary, which lists every inspected commit, and each commit's inspection on demand.
import { inspectionDecoder } from './inspection-delta.js?v=c53e7d4a97d42cee300a26565433ce9e80784f315c2e5592822ea838ec59d9c9';
import { decodeViewerSummary, readSummaryBlocks, summaryBlockSize, validSummaryBlocks } from './viewer-summary.js?v=ec302a60e8e8d73d6fe446eafdeac1056dd88da970e956e7981fe0e622f22a6d';
import { summarySchema } from './summary-model.js?v=1e3682ec4c1e5d727491683d526f81058f7e382b0eb43d3f8dfa5d1ab2321acd';
import { sourceLocator } from './viewer-source.js?v=3ca0ee329a874f30010057bfb8454884676624c89e3df8914ae4e6829cd82208';
const shaPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export class ViewerSummaryChanged extends Error {
    constructor() {
        super('The repository summary changed');
        this.name = 'ViewerSummaryChanged';
    }
}
export async function loadViewerData(mode) {
    const summary = await readSummary();
    const reports = [...summary.commits];
    const metrics = [...(summary.metrics ?? [])];
    const quality = Object.create(null);
    const context = Object.create(null);
    const counts = Object.create(null);
    const details = new Map();
    function record(commit) {
        details.set(commit.sha, commit.detail);
        quality[commit.sha] = commit.quality;
        counts[commit.sha] = commit.counts;
        context[commit.sha] = { exclusions: null, boundary: commit.profileBoundary ?? null, security: commit.counts?.security };
    }
    reports.forEach(record);
    const sources = sourceLocator(summary.sources);
    function decoder(cache) {
        return inspectionDecoder(async (path) => {
            const response = await fetch(`./${path}`, { cache });
            return response.ok ? response.text() : undefined;
        }, async (path) => {
            const response = await fetch(`./${path}`, { cache });
            return response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined;
        });
    }
    const decode = decoder();
    function readInspection(path, sha, read = decode) {
        const prefix = `${mode === 'local' ? 'inspection' : 'details'}/${sha}-`;
        if (!path.startsWith(prefix) || !/^[a-f0-9]{64}\.json$/.test(path.slice(prefix.length)))
            return Promise.resolve(null);
        return read(path).catch(() => null);
    }
    return {
        reports, quality, context, counts, metrics,
        total: reports.length + (summary.blocks?.length ?? 0) * summaryBlockSize,
        ...(summary.blocks ? { async loadOlder() {
                const prior = reports.length;
                const positions = new Map(metrics.map(({ id }, index) => [id, index]));
                for (const block of await readSummaryBlocks(summary, path => readSummaryJson(`./${path}`))) {
                    const slots = block.metrics?.map(metric => {
                        let position = positions.get(metric.id);
                        if (position === undefined) {
                            position = metrics.length;
                            metrics.push(metric);
                            positions.set(metric.id, position);
                        }
                        return position;
                    });
                    const remap = slots?.some((position, index) => position !== index) ? slots : undefined;
                    for (const commit of block.commits) {
                        const row = remap ? remapped(commit, remap) : commit;
                        record(row);
                        reports.push(row);
                    }
                }
                return reports.slice(prior);
            } } : {}),
        ...(sources ? { sources } : {}),
        ...(typeof summary.source?.branch === 'string' && summary.source.branch.trim() ? { branch: summary.source.branch.trim() } : {}),
        async loadDetails(sha) {
            const path = details.get(sha);
            if (path === undefined)
                return null;
            const asset = await readInspection(path, sha);
            if (asset)
                return asset;
            const next = await readSummary('reload').catch(() => null);
            if (!next)
                return null;
            let current = next.commits.find(commit => commit.sha === sha);
            if (!current && next.blocks) {
                const older = await readSummaryBlocks(next, name => readSummaryJson(`./${name}`)).catch(() => null);
                if (!older)
                    return null;
                current = older.flatMap(block => block.commits).find(commit => commit.sha === sha);
            }
            if (current?.detail !== path)
                throw new ViewerSummaryChanged();
            return readInspection(path, sha, decoder('reload'));
        },
    };
}
/** A commit's values at the positions the history's metric list gives them, where its block lists the metrics otherwise. */
function remapped(commit, remap) {
    if (!commit.values)
        return commit;
    const values = {};
    for (const [index, value] of Object.entries(commit.values)) {
        const position = remap[Number(index)];
        if (position !== undefined)
            values[position] = value;
    }
    return { ...commit, values };
}
async function readSummaryJson(path, cache) {
    const response = await fetch(path, { cache });
    if (!response.ok)
        throw new Error('Could not load the repository summary');
    return response.json();
}
async function readSummary(cache) {
    const data = decodeViewerSummary(await readSummaryJson('./summary.json?v=f3a3db0c407f5a2e40374a3782fa63e8fa9ce1e9128e45f7015f3292580647b3', cache));
    if (data?.schema !== summarySchema || !Array.isArray(data.commits)
        || !validSummaryBlocks(data.blocks, data.commits.length)
        || data.commits.some(commit => !commit || !shaPattern.test(commit.sha) || !commit.quality))
        throw new Error('Unsupported repository summary');
    return data;
}
