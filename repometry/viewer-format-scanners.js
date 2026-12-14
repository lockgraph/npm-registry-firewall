// The viewer's own scanners for the formats it knows by language id: data and markup formats, shell scripts and the
// lockfiles written in a data format. They need no syntax data, so they colour exports made before any was recorded.
import { ahead, closeWith, jsonTokenizer, lineTokenizer, takeMatch, tomlTokenizer, upTo } from './viewer-data-scanners.js?v=c2a1d7bcd8afeb6d6be6a95c535b2f8e1c638b98c844935d4d2e35c37a1d0b87';
import { lockfileFormat } from './viewer-languages.js?v=322e9b37114beb782ab550774d2206d3e34448faabce918c8c19d9b22cb27551';
import { markupTokenizer } from './viewer-markup-scanner.js?v=83c8eb9ce8ca54acf0e7fb6cbbcf182a0243f8aabb8af8ee1c01952caf17caf1';
import { char, form, grammarOf, marked, scanLines, take } from './viewer-tokenizer.js?v=8c7c091a36596e3c3011005710aba986a99b68fb9efe081ffd6f7b18c9b63f97';
import { yamlTokenizer } from './viewer-yaml-scanner.js?v=5d464436fdc1c7e58909a7db8fccedeeb931fe57302ecfe4b38db747aebc5b18';
// CommonMark 0.31 §§4.2, 4.5, 4.7, 6.1, 6.3, 6.4, 6.5 and 6.6, with YAML front matter as the static site tools read it.
const markdownFence = /^ {0,3}(`{3,}|~{3,})/;
const markdownHeading = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const markdownReference = /^ {0,3}\[[^\]]+\]:[ \t]*/;
const markdownTarget = /<[^>\n]*>|[^\s)]+/y;
const markdownAutolink = /<[A-Za-z][\w+.-]{1,31}:[^\s<>]*>/y;
const markdownText = /[^\\<`\]]+/y;
const backticks = /`+/y;
const frontMatterStart = /^---[ \t]*$/;
const frontMatterEnd = /^(?:---|\.\.\.)[ \t]*$/;
/** The end of a code span that opens with the backtick run at `at`: after the closing run of the same length, or -1. */
function codeSpanEnd(line, at, length) {
    const run = '`'.repeat(length);
    for (let index = line.indexOf(run, at + length); index >= 0; index = line.indexOf(run, index + 1)) {
        if (line[index - 1] !== '`' && line[index + length] !== '`')
            return index + length;
    }
    return -1;
}
function markdownTokenizer() {
    const state = { first: true, frontMatter: undefined, fence: undefined, comment: false };
    return lineTokenizer(reader => {
        const opening = state.first;
        state.first = false;
        if (opening && frontMatterStart.test(reader.line)) {
            state.frontMatter = yamlTokenizer();
            return upTo(reader, 'k', reader.line.length);
        }
        if (state.frontMatter)
            return inFrontMatter(reader, state, state.frontMatter);
        if (state.fence !== undefined)
            return inFence(reader, state, state.fence);
        if (state.comment || !blockStart(reader, state))
            inline(reader, state);
    });
}
function inFrontMatter(reader, state, frontMatter) {
    if (frontMatterEnd.test(reader.line)) {
        state.frontMatter = undefined;
        return upTo(reader, 'k', reader.line.length);
    }
    for (const [kind, value] of frontMatter(reader.line))
        reader.emit(kind, value);
}
function inFence(reader, state, fence) {
    const { line } = reader;
    const closing = markdownFence.exec(line);
    if (closing && closing[1][0] === fence[0] && closing[1].length >= fence.length && !line.slice(closing[0].length).trim()) {
        state.fence = undefined;
    }
    upTo(reader, 's', line.length);
}
/** Takes a line that opens a fence or is a heading whole, and says whether it did; a reference's target too. */
function blockStart(reader, state) {
    const { line } = reader;
    const opened = markdownFence.exec(line);
    if (opened && !(opened[1][0] === '`' && line.slice(opened[0].length).includes('`'))) {
        state.fence = opened[1];
        upTo(reader, 's', line.length);
        return true;
    }
    if (markdownHeading.test(line)) {
        upTo(reader, 'k', line.length);
        return true;
    }
    const reference = markdownReference.exec(line);
    if (reference) {
        upTo(reader, '', reference[0].length);
        takeMatch(reader, markdownTarget, 'p');
    }
    return false;
}
function inline(reader, state) {
    while (reader.at < reader.line.length)
        state.comment = state.comment ? !closeWith(reader, '-->', 'c') : inlineToken(reader);
}
/** Takes one inline token, and says whether it opens an HTML comment that the line leaves open. */
function inlineToken(reader) {
    const { line, at } = reader;
    if (line.startsWith('<!--', at))
        return !closeWith(reader, '-->', 'c', at + 4);
    if (line[at] === '\\')
        upTo(reader, '', Math.min(at + 2, line.length));
    else if (line[at] === '`')
        codeSpan(reader);
    else if (line.startsWith('](', at)) {
        upTo(reader, '', at + 2);
        takeMatch(reader, markdownTarget, 'p');
    }
    else if (!autolink(reader) && !takeMatch(reader, markdownText, ''))
        upTo(reader, '', at + 1);
    return false;
}
function codeSpan(reader) {
    const length = ahead(reader, backticks).length;
    const end = codeSpanEnd(reader.line, reader.at, length);
    upTo(reader, end < 0 ? '' : 's', end < 0 ? reader.at + length : end);
}
function autolink(reader) {
    const link = ahead(reader, markdownAutolink);
    if (!link)
        return false;
    upTo(reader, '', reader.at + 1);
    upTo(reader, 'p', reader.at + link.length - 2);
    upTo(reader, '', reader.at + 1);
    return true;
}
// Bash Reference Manual §§3.1.2, 3.1.3 and 3.2.1. Colour complete unquoted words without parsing their command position.
const bashGrammar = {
    ...grammarOf({ keywords: ['case', 'coproc', 'do', 'done', 'elif', 'else', 'esac', 'fi', 'for', 'function',
            'if', 'in', 'select', 'then', 'time', 'until', 'while'] }),
    forms: [
        form('s', "$'", "'"), form('s', '$"', '"'),
        form('s', "'", "'", false, true), form('s', '"', '"'),
    ],
};
// fish documentation, Language: the block, conditional and combiner keywords. Single quotes take \' and \\ escapes.
const fishGrammar = {
    ...grammarOf({ keywords: ['and', 'begin', 'break', 'case', 'continue', 'else', 'end', 'for', 'function', 'if', 'in',
            'not', 'or', 'return', 'switch', 'while'] }),
    forms: [form('s', "'", "'"), form('s', '"', '"')],
};
const shellBoundary = /^[ \t;|&()<>]$/;
const shellWord = /^(?:[^ \t;|&()<>'"\\$]|\$(?!['"]))+/;
function scanShellLine(cursor) {
    let wordStart = true;
    while (cursor.at < cursor.line.length)
        wordStart = scanShellPart(cursor, wordStart);
}
/** Returns whether the next token begins a shell word. */
function scanShellPart(cursor, wordStart) {
    if (marked(cursor))
        return false;
    const current = char(cursor);
    if (wordStart && current === '#') {
        take(cursor, 'c', cursor.line.length);
        return false;
    }
    if (shellBoundary.test(current)) {
        take(cursor, '', cursor.at + 1);
        return true;
    }
    if (current === '\\') {
        take(cursor, '', Math.min(cursor.at + 2, cursor.line.length));
        return false;
    }
    // Fish has no $'…' or $"…" strings: there the dollar is a plain character, and the quote after it opens a string.
    const word = shellWord.exec(cursor.line.slice(cursor.at))?.[0] ?? current;
    const next = char(cursor, word.length);
    const keyword = wordStart && (next === undefined || shellBoundary.test(next)) && cursor.grammar.keywords.has(word);
    take(cursor, keyword ? 'k' : '', cursor.at + word.length);
    return false;
}
/** Shell scripts, rc files included, by the Bash scanner; fish scripts by the same scanner with fish's keywords. */
function shellTokenizer(path) {
    return scanLines(/\.fish$/i.test(path) ? fishGrammar : bashGrammar, scanShellLine);
}
const scanners = {
    json: jsonTokenizer, yaml: yamlTokenizer, toml: tomlTokenizer, markdown: markdownTokenizer,
    html: markupTokenizer, vue: markupTokenizer, svelte: markupTokenizer, shell: shellTokenizer, bash: shellTokenizer,
    lockfile: path => {
        const format = lockfileFormat(path);
        return format === undefined ? undefined : scanners[format](path);
    },
};
/** The viewer's own scanner for a file of the given language id, where it has one. */
export function formatTokenizer(language, path) {
    return language !== undefined && Object.hasOwn(scanners, language) ? scanners[language](path) : undefined;
}
