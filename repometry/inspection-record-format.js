import { compareInspectionPaths } from './inspection-path-index.js?v=62f3d211838d35b6bef4e5189bc6a74eab1756edba9028e1e9ef4bc0a1216af0';
export function isInspectionRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function isInspectionPathKey(key) {
    return /^(?:-1|0|[1-9][0-9]*)$/.test(key);
}
export function orderInspectionFunctions(left, right) {
    return right.complexity - left.complexity || compareInspectionPaths(left.path, right.path) || (left.line ?? 0) - (right.line ?? 0);
}
