import { compactJsonSchema, unpackJson } from './compact-json.js?v=337a9c336078c6fa875b4149d5a4b0f879ec1c6c90127dd7e946f8d1223f22f6';
const inspectionStringsSchema = 'urn:repometry:schema:viewer-inspection-strings:1';
const sharedInspectionJsonSchema = 'urn:repometry:schema:inspection-shared-json:1';
export const inspectionStringsRoute = /^details\/strings-[a-f0-9]{64}\.json$/;
export function readInspectionStrings(text) {
    const value = JSON.parse(text);
    if (value?.schema !== inspectionStringsSchema || !Array.isArray(value.strings)
        || !value.strings.every(word => typeof word === 'string') || new Set(value.strings).size !== value.strings.length) {
        throw new Error('Invalid shared inspection strings');
    }
    return value.strings;
}
export async function unpackInspectionJson(value, load) {
    const shared = value;
    if (shared?.schema !== sharedInspectionJsonSchema)
        return unpackJson(value);
    if (typeof shared.sharedStrings !== 'string' || !inspectionStringsRoute.test(shared.sharedStrings)
        || !Array.isArray(shared.strings))
        throw new Error('Invalid shared inspection JSON');
    const dictionary = await load(shared.sharedStrings);
    const strings = shared.strings.map(entry => {
        if (typeof entry === 'string')
            return entry;
        if (!Number.isSafeInteger(entry) || entry < 0 || entry >= dictionary.length) {
            throw new Error('Invalid shared inspection string reference');
        }
        return dictionary[entry];
    });
    return unpackJson({ ...shared, schema: compactJsonSchema, strings });
}
