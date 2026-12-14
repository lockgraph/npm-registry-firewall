// Source text for a file at a commit, fetched where the export says it can be had, and the file's page on its forge.
import { textAsset, ViewerAssetCache } from './viewer-asset-cache.js?v=075adb896008569ca35ee24cea877dd6f6b541bd3fdb139ed541d509802f487a';
/**
 * Fills a locator's template. A path keeps its slashes under {path} and loses them under {path:component}, as the
 * GitLab API wants. A fragment that names {line} is dropped when there is no line, so the link opens the file.
 */
export function expandLocator(template, { revision, path, line }) {
    const hash = template.indexOf('#');
    const fragment = hash < 0 ? '' : template.slice(hash);
    const base = hash < 0 ? template : template.slice(0, hash);
    const kept = line === undefined && fragment.includes('{line}') ? '' : fragment;
    const values = {
        revision: encodeURIComponent(revision),
        'path:component': encodeURIComponent(path),
        path: path.split('/').map(encodeURIComponent).join('/'),
        line: String(line),
    };
    return (base + kept).replace(/\{(revision|path:component|path|line)\}/g, (_, name) => values[name]);
}
/** A locator the viewer can use: a fetch URL that is web or site-relative, and a page link only over http(s). */
export function sourceLocator(value) {
    if (typeof value !== 'object' || value === null)
        return undefined;
    const { provider, url, web } = value;
    if (typeof provider !== 'string' || typeof url !== 'string' || !url.includes('{path'))
        return undefined;
    if (!sourceAddress(url))
        return undefined;
    return { provider, url, ...(typeof web === 'string' && httpAddress.test(web) && sourceAddress(web) ? { web } : {}) };
}
const httpAddress = /^https?:\/\//i;
function sourceAddress(url) {
    // The URL parser otherwise strips control characters and can turn backslashes into authority separators.
    return !/[\u0000-\u001f\u007f\\]|^\s|\s$|^\/\//u.test(url)
        && (httpAddress.test(url) || !/^[a-z][a-z\d+.-]*:/i.test(url));
}
const providerNames = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket', gitea: 'Gitea' };
let locator;
const sources = new ViewerAssetCache(64, 8 * 1024 ** 2, true);
/** The export's locator, from the summary; none means the report has no source navigation. */
export function useSources(value) {
    locator = value;
}
/**
 * The file's text at the commit, or null when it cannot be had: no locator, a private repository, a commit that was
 * never pushed, a network failure. Nothing is requested until a file or an excerpt opens; recent URLs share the result.
 */
export function loadSource(sha, path) {
    if (!locator)
        return Promise.resolve(null);
    const url = expandLocator(locator.url, { revision: sha, path });
    if (!sourceAddress(url))
        return Promise.resolve(null);
    return sources.load(url, () => fetch(url).then(response => response.ok ? response.text() : null).catch(() => null).then(textAsset));
}
/** The page that shows the file on its forge, when the export names one. */
export function sourcePage(sha, path, line) {
    if (!locator?.web)
        return null;
    const name = providerNames[locator.provider.toLowerCase()] ?? locator.provider.charAt(0).toUpperCase() + locator.provider.slice(1);
    return { href: expandLocator(locator.web, { revision: sha, path, line }), provider: name };
}
