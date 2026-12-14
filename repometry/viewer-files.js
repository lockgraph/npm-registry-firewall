import { diagnosticsView } from './viewer-diagnostics.js?v=e87be1ca672f683d59817a502a96880ab8e1cc3c3192217685f9e0b87ccaddcf';
import { parentPath } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { fileView } from './viewer-file-source.js?v=50f71a5accc30bdaa2736b2f4916481564b1db62f95a10077bc8c0db47f39744';
import { hotspotView } from './viewer-hotspots.js?v=acafc040b8082f59446c971f7a4fc2e9ffdc896cf3f23de3dce3b6da7899bf4b';
import { useDetails } from './viewer-inspection.js?v=2843756cda160d50b0ab8b1fb0b01fb89800f18deaddc7bf1864a4ffe091ec6f';
import { issuesView } from './viewer-issues.js?v=1589fa396c7ae52f8850ada5e8dd193d6cfb33d75d9664f3334be600eb753340';
import { metricsView } from './viewer-metrics-view.js?v=b1f0e3978af3c534398672884fb5506e1538ef56cfe871780221018e6ca873b5';
/**
 * The finding categories Repometry counts as code smells, mirroring core's quality summary (structure and
 * duplication), so the Overview's smell count links to exactly the findings it counts.
 */
export const codeSmellCategories = ['structure', 'duplication'];
/** The finding categories behind the security level, as the Overview's security column counts them. */
export const securityCategories = ['security', 'dependency', 'secret', 'infrastructure'];
const preferences = new WeakMap();
/** A reader's choices on these pages, kept per container while the viewer stays open. */
function preferencesOf(container, details) {
    // A small codebase reads best as one flat list; a large one starts from its folders.
    const settings = preferences.get(container) ?? { mode: details.metrics.files.length <= 1000 ? 'list' : 'tree', sort: 0, ascending: true,
        hotspot: 'complexity', columns: new Map(), unanalysed: false };
    preferences.set(container, settings);
    return settings;
}
/** The pages that read one inspection: Metrics (or an open file), Hotspots, Findings and Diagnostics. */
export function renderFileView(container, view, details, navigation) {
    useDetails(details);
    const settings = preferencesOf(container, details);
    const selectedFile = details.metrics.files.find(file => file.path === navigation.file);
    const requested = selectedFile && view === 'metrics' ? parentPath(selectedFile.path) : navigation.directory;
    const directory = details.metrics.directories.find(entry => entry.path === requested)?.path ?? '';
    const pages = {
        metrics: () => selectedFile && navigation.source
            ? fileView(details, navigation, selectedFile, navigation.source)
            : metricsView(details, navigation, settings, directory, selectedFile),
        hotspots: () => hotspotView(details, navigation, settings, directory),
        issues: () => issuesView(details, navigation),
        diagnostics: () => diagnosticsView(details, navigation),
    };
    container.replaceChildren(pages[view]());
}
