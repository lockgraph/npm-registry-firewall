import { byId, byName } from './dependency-table-format.js?v=d0685679c1b273f397cb3b59a718fd690dc53a689e45c28fe599a2cbbbb99cef';
const escapes = { '\\': '\\', t: '\t', n: '\n', r: '\r' };
export function invalid(field) {
    throw new Error('Invalid dependency asset ' + field);
}
export function number(value, field, signed = false) {
    const pattern = signed ? /^-?[1-9]\d*$|^0$/ : /^(0|[1-9]\d*)$/;
    const parsed = Number(value);
    if (!pattern.test(value) || !Number.isSafeInteger(parsed))
        invalid(field);
    return parsed;
}
export function required(value, field) {
    if (value === '')
        invalid(field);
    return value;
}
export function choice(value, options, field) {
    const result = options.find(item => item === value);
    if (result === undefined)
        invalid(field);
    return result;
}
/** Counts bound allocation before rows are decoded. An ordinary value cannot terminate a section. */
export class TableReader {
    position = 1;
    lines;
    constructor(text, schema) {
        if (!text.endsWith('\n') || text.includes('\r'))
            invalid('line endings');
        this.lines = text.slice(0, -1).split('\n');
        if (this.lines[0] !== schema)
            invalid('schema');
    }
    count(name) {
        const [label, value] = this.line(2);
        if (label !== name)
            invalid('section ' + name);
        const count = number(value, name);
        if (count > this.lines.length - this.position)
            invalid('count for ' + name);
        return count;
    }
    line(fields) {
        const raw = this.lines[this.position++];
        if (raw === undefined)
            invalid('row');
        const parts = raw.split('\t');
        if (fields !== undefined && parts.length !== fields)
            invalid('row width');
        return parts.map(part => !part.includes('\\') ? part : part.replace(/\\(.)|\\$/g, (_, code) => {
            if (code === undefined || !Object.hasOwn(escapes, code))
                invalid('escape');
            return escapes[code];
        }));
    }
    rows(name, read) {
        return Array.from({ length: this.count(name) }, read);
    }
    has(name) {
        return this.lines[this.position]?.startsWith(name + '\t') === true;
    }
    end() {
        if (this.position !== this.lines.length)
            invalid('trailing content');
    }
}
/** The fields whose value is defined, in their order. */
export function known(fields) {
    return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}
export function decodeTargets(fields, field) {
    if (!fields.length)
        invalid(field);
    return fields.map(target => target.startsWith(byName) || target.startsWith(byId) ? target : invalid(field));
}
