import { inspectionColumnValues } from './inspection-columns.js?v=2e439ed69209fd9d6854b8e77bf3151f824bd233a0de6c448587a189fe193557';
import { applyInspectionChanges } from './inspection-changes.js?v=38cc7a7abbfc845b3b496be46cc189ae1929bc5fe62ce53614057156202d549c';
import { isInspectionRecord } from './inspection-records.js?v=f976b44ce9ca1cb6b487a16b865f52898aea1baa4ce5b2ec5a4a97dd7814014d';
import { sha256 } from './sha256.js?v=79f9e8344b10ef4cb79816ed8091d0aa7426f04e60c1a5d242db405c8be48c9d';
export const inspectionPagesSchema = 'urn:repometry:schema:viewer-inspection:6';
export const compactPagesSchema = 'urn:repometry:schema:viewer-inspection:7';
export const packedIndexRoute = /^details\/paths-([a-f0-9]{64})\.gz$/;
export const inspectionPageRoute = /^details\/page-[a-f0-9]{64}\.gz$/;
/** Names in v7 address the uncompressed payload so compression levels can vary on re-export. */
export async function gzipText(bytes, expected) {
    const stream = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('gzip'));
    const response = new Response(stream);
    if (!expected)
        return response.text();
    const raw = await response.arrayBuffer();
    const subtle = raw.byteLength < 8 * 1024 ? undefined : globalThis.crypto?.subtle;
    if (subtle) {
        const digest = new Uint8Array(await subtle.digest('SHA-256', raw));
        validateDigest(Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join(''), expected);
    }
    else {
        checkInspectionDigest(raw, expected);
    }
    return new TextDecoder().decode(raw);
}
export function checkInspectionDigest(raw, expected) {
    validateDigest(sha256(raw instanceof Uint8Array ? raw : new Uint8Array(raw)), expected);
}
function validateDigest(actual, expected) {
    if (actual !== expected)
        throw new Error('Inspection asset digest mismatch');
}
export async function readPage(bytes, expected) {
    const value = JSON.parse(await gzipText(bytes, expected));
    if (!Array.isArray(value) || (value.length !== 3 && !(expected && value.length === 4)))
        throw new Error('Invalid inspection page');
    if (!Array.isArray(value[0]) || !Array.isArray(value[2]) || value[2].length > 256)
        throw new Error('Invalid inspection page');
    const [keys, columns, descriptors] = value;
    const events = value.length === 4 ? unpackEvents(descriptors, value[3]) : descriptors;
    const rows = inspectionColumnValues(columns);
    if (rows.length !== keys.length || !keys.every(isString) || new Set(keys).size !== keys.length)
        throw new Error('Invalid inspection page keys');
    const base = Object.fromEntries(keys.map((key, index) => [key, rows[index]]));
    return (end) => {
        if (!Number.isInteger(end) || end < 0 || end > events.length)
            throw new Error('Invalid inspection cursor');
        const records = Object.assign(Object.create(null), base);
        for (const event of events.slice(0, end)) {
            if (!Array.isArray(event) || !isInspectionRecord(event[0]) || !isStringList(event[1]))
                throw new Error('Invalid inspection event');
            applyInspectionChanges(records, event[0], event[1], true);
        }
        return records;
    };
}
/** The value column runs across all events in one page, in the order of the changed keys. */
function unpackEvents(descriptors, column) {
    const values = inspectionColumnValues(column);
    let at = 0;
    const events = descriptors.map(event => {
        if (!Array.isArray(event) || event.length !== 2)
            throw new Error('Invalid inspection event');
        const [keys, drop] = event;
        if (!isStringList(keys) || new Set(keys).size !== keys.length || at + keys.length > values.length || !isStringList(drop)) {
            throw new Error('Invalid inspection event columns');
        }
        const set = Object.create(null);
        for (const key of keys)
            set[key] = values[at++];
        return [set, drop];
    });
    if (at !== values.length)
        throw new Error('Unused inspection event values');
    return events;
}
function isString(value) {
    return typeof value === 'string';
}
function isStringList(value) {
    return Array.isArray(value) && value.every(isString);
}
