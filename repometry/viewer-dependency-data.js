// The dependency inventory: counts from the summary for the Overview, and each inspection's packages on demand. Only
// this module knows how the package list is encoded; every page reads the decoded shape below.
import { decodeDependencyAsset, dependencyParts } from './dependency-table.js?v=bad3f5ed20c793050cbc4ee9678749d43b65f2ea138dfc076751ea7df1bb4fa2';
import { textAsset, ViewerAssetCache } from './viewer-asset-cache.js?v=075adb896008569ca35ee24cea877dd6f6b541bd3fdb139ed541d509802f487a';
/** The counts the summary keeps for a commit; absent where the inspection has no lockfile or SBOM. */
export function dependencyCounts(report) {
    return report.dependencies;
}
const assets = new ViewerAssetCache(3, 24 * 1024 ** 2);
const parts = new ViewerAssetCache(1024, 16 * 1024 ** 2);
/** An inventory already here, so a page drawn again shows it at once instead of a loading line. */
export function loadedDependencies(path) {
    return assets.get(path) ?? undefined;
}
/** A relative path inside the report, as the inspection names it; anything else is not fetched. */
function local(path) {
    return path !== '' && !path.startsWith('/') && !/^[a-z][a-z\d+.-]*:/i.test(path) && !path.split('/').includes('..');
}
/**
 * The asset's text as the decoded shape; a table that does not decode reads as no inventory. A yes-or-no flag a
 * package leaves out becomes "no" where its lockfile lists the fact, so it stays absent only where it is not recorded.
 */
function decode(index, texts) {
    let asset;
    try {
        asset = decodeDependencyAsset(index, texts);
    }
    catch {
        return null;
    }
    const inputs = asset.inputs;
    return { ...asset.advisories ? { advisories: asset.advisories } : {}, inputs: inputs.map(input => {
            const listed = (fact) => input.facts.includes(fact);
            const defaults = { ...listed('direct') ? { direct: false } : {}, ...listed('integrity') ? { hasIntegrity: false } : {},
                ...listed('installScripts') ? { installScripts: false } : {} };
            return Object.keys(defaults).length ? { ...input, packages: input.packages.map(item => ({ ...defaults, ...item })) } : input;
        }) };
}
async function readText(path) {
    try {
        const response = await fetch(`./${path}`);
        return response.ok ? await response.text() : null;
    }
    catch {
        return null;
    }
}
/** The index, then every part it lists at once, from the index's folder. */
async function readInventory(path) {
    const index = await readText(path);
    if (index === null)
        return null;
    let names;
    try {
        names = dependencyParts(index);
    }
    catch {
        return null;
    }
    const folder = path.slice(0, path.lastIndexOf('/') + 1);
    const texts = await Promise.all(names.map(name => {
        const part = `${folder}${name}.tsv`;
        return parts.load(part, () => readText(part).then(textAsset));
    }));
    const found = new Map();
    names.forEach((name, position) => {
        const text = texts[position];
        if (text !== null && text !== undefined)
            found.set(name, text);
    });
    const value = found.size === names.length ? decode(index, found) : null;
    if (value === null)
        return null;
    // Charge for encoded strings and approximate the decoded object overhead by row count.
    let weight = index.length * 2 + (value.advisories?.length ?? 0) * 256;
    for (const text of found.values())
        weight += text.length * 2;
    for (const input of value.inputs) {
        weight += 256 * (1 + input.packages.length) + 64 * (input.lockfile?.edges.length ?? 0);
    }
    return { value, weight };
}
/**
 * The packages of an inspection, by the path its details name, which is taken as it is. Commits with the same
 * lockfiles share one index, and nearby commits reuse recent parts. A failed fetch is retried on the next visit.
 */
export function loadDependencies(path) {
    if (!local(path))
        return Promise.resolve(null);
    return assets.load(path, () => readInventory(path));
}
