import { unpackJson } from './compact-json.js?v=337a9c336078c6fa875b4149d5a4b0f879ec1c6c90127dd7e946f8d1223f22f6';
import { isInspectionRecord } from './inspection-records.js?v=f976b44ce9ca1cb6b487a16b865f52898aea1baa4ce5b2ec5a4a97dd7814014d';
export const inspectionSectionsSchema = 'urn:repometry:schema:viewer-inspection-sections:1';
export const inspectionSectionsRoute = /^details\/sections-[a-f0-9]{64}\.json$/;
const sectionNames = new Set(['inspection.profile', 'inspection.components', 'metrics.catalog', 'metrics.languages']);
export function sharedInspectionSections(records) {
    return Object.fromEntries(Object.entries(records).filter(([key]) => sectionNames.has(key)));
}
export function withSharedInspectionSections(records, path) {
    return { ...Object.fromEntries(Object.entries(records).filter(([key]) => !sectionNames.has(key))), sections: path };
}
export function readInspectionSections(text) {
    const data = unpackJson(JSON.parse(text));
    if (!isInspectionRecord(data) || data.schema !== inspectionSectionsSchema || !isInspectionRecord(data.sections)) {
        throw new Error('Invalid inspection sections');
    }
    if (!Object.keys(data.sections).every(key => sectionNames.has(key)))
        throw new Error('Invalid shared inspection section');
    return data.sections;
}
