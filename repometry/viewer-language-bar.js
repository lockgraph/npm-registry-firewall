import { element, percent, swatch } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { sameClause } from './viewer-filter.js?v=bb8e924bfc0a221173ad7c4ea86838ba6922697d1dcaf5d9f599b8d1ac5606cf';
import { ignoredLabel, languageColor, languageShares, lockfilesLabel } from './viewer-languages.js?v=322e9b37114beb782ab550774d2206d3e34448faabce918c8c19d9b22cb27551';
import { labelOf } from './viewer-metrics.js?v=419464a44224c972449c2a7f826a0f5718dbec82425b8b7f0453978fb94ea77c';
/** Lockfiles and the files no plugin read stand at the end in muted tones: categories, not languages. */
const categories = new Map([
    [lockfilesLabel, { clause: { kind: 'lockfile', value: 'yes' }, color: 'var(--lockfile)', className: 'fx-language-lockfile' }],
    [ignoredLabel, { clause: { kind: 'analysed', value: 'no' }, color: 'var(--grade-none)', className: 'fx-language-unread' }],
]);
/** The clause a language's chip stands for. */
function clauseOf(language) {
    return categories.get(language)?.clause ?? { kind: 'lang', value: language };
}
/** Whether the query holds a language's clause: a language by name in any case, a category exactly. */
function holds(clauses, language) {
    const clause = clauseOf(language);
    if (clause.kind !== 'lang')
        return clauses.some(other => sameClause(other, clause));
    return clauses.some(other => other.kind === 'lang' && other.value.toLowerCase() === language.toLowerCase());
}
/** The query with a language's chip pressed or released. */
export function toggleLanguage(clauses, language) {
    const clause = clauseOf(language);
    if (!holds(clauses, language))
        return [...clauses, clause];
    if (clause.kind !== 'lang')
        return clauses.filter(other => other.kind !== clause.kind);
    return clauses.filter(other => !(other.kind === 'lang' && other.value.toLowerCase() === language.toLowerCase()));
}
/** A share too small to round to 0.1% still reads as present, not as 0%. */
export function shareText(ratio) {
    return ratio > 0 && ratio < 0.0005 ? `<${percent(0.001)}` : percent(ratio);
}
function chip(language, share, color, pressed) {
    const category = categories.get(language);
    const toggle = element('button', category ? `fx-language ${category.className}` : 'fx-language');
    toggle.type = 'button';
    toggle.setAttribute('aria-pressed', String(pressed));
    toggle.append(swatch('fx-language-dot', color), element('span', 'fx-language-name', language), element('span', 'fx-language-share', share));
    return toggle;
}
/**
 * The languages of the selection as one bar, with a legend whose names toggle their chips in the query. Nothing shows
 * for a single language or no weight at all.
 */
export function renderLanguages(container, files, clauses, set) {
    const { measure, shares } = languageShares(files);
    const total = shares.reduce((sum, [, weight]) => sum + weight, 0);
    container.hidden = shares.length < 2 || total === 0;
    if (container.hidden)
        return;
    // Any language in the query dims the rest of the bar, even one this selection does not hold.
    const anyPicked = clauses.some(clause => clause.kind === 'lang') || [...categories.keys()].some(name => holds(clauses, name));
    const bar = element('div', 'fx-language-bar');
    bar.setAttribute('aria-hidden', 'true');
    const legend = element('div', 'fx-language-legend');
    legend.setAttribute('role', 'group');
    const measured = measure === 'bytes' ? 'size' : labelOf(measure).toLowerCase();
    legend.setAttribute('aria-label', `Languages by ${measured}`);
    for (const [language, weight] of shares) {
        const pressed = holds(clauses, language);
        const color = categories.get(language)?.color ?? languageColor(language);
        const segment = element('span', !anyPicked || pressed ? 'fx-language-segment' : 'fx-language-segment fx-off');
        segment.style.flexGrow = String(weight);
        segment.style.background = color;
        bar.append(segment);
        const toggle = chip(language, shareText(weight / total), color, pressed);
        toggle.addEventListener('click', () => set(toggleLanguage(clauses, language)));
        legend.append(toggle);
    }
    container.replaceChildren(bar, legend);
}
