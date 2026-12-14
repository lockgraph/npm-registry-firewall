// Which colours a file's lines get, and the nodes that draw them.
import { element } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { formatTokenizer } from './viewer-format-scanners.js?v=c94ce3bbabda2f20df485ff0809653c027053945fc52edf5f3ca7640cd5f3c01';
import { languageIdOf, syntaxOf } from './viewer-languages.js?v=322e9b37114beb782ab550774d2206d3e34448faabce918c8c19d9b22cb27551';
import { tokenizer } from './viewer-tokenizer.js?v=8c7c091a36596e3c3011005710aba986a99b68fb9efe081ffd6f7b18c9b63f97';
/**
 * How a file's lines are coloured, in this order of choice: by the syntax its language declares, with the data
 * scanner; otherwise by the viewer's own scanner for its language id (JSON, YAML, TOML, Markdown, HTML, Vue, Svelte,
 * shell, and the lockfiles written in one of these data formats); otherwise as plain text.
 */
export function sourceTokenizer(path) {
    const syntax = syntaxOf(path);
    return syntax ? tokenizer(syntax) : formatTokenizer(languageIdOf(path), path) ?? tokenizer(undefined);
}
/** A line's runs as nodes: coloured spans and plain text. */
export function runNodes(lineRuns) {
    return lineRuns.map(([kind, value]) => kind ? element('span', `tok-${kind}`, value) : document.createTextNode(value));
}
/** Highlights a file's lines, or a snippet of them, by the syntax of the file's language. */
export function highlighter(path) {
    const tokenize = sourceTokenizer(path);
    return line => runNodes(tokenize(line));
}
