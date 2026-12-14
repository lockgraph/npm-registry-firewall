import { isInspectionPathKey, isInspectionRecord } from './inspection-records.js?v=f976b44ce9ca1cb6b487a16b865f52898aea1baa4ce5b2ec5a4a97dd7814014d';
export const inspectionRowsSchema = 'urn:repometry:schema:viewer-inspection-rows:1';
export const inspectionRowsRoute = /^details\/rows-[a-f0-9]{64}\.json$/;
export function readInspectionRows(value) {
    if (!isInspectionRecord(value) || value.schema !== inspectionRowsSchema || !isInspectionRecord(value.rows)
        || !Object.entries(value.rows).every(([key, row]) => isInspectionPathKey(key) && isInspectionRecord(row))) {
        throw new Error('Invalid inspection rows');
    }
    return value.rows;
}
