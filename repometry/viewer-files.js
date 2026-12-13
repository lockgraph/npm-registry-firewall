import { diagnosticsView } from './viewer-diagnostics.js?v=3eb482c37b9991622649125a6551daeb0f10d956ee97ab681fd48f89126da9a5';
import { parentPath } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { fileView } from './viewer-file-source.js?v=5c9bfc430b1b748a9c9f17fbe2fb5a43cecd6dc22cf4d8e58e0adf840dbacc7d';
import { hotspotView } from './viewer-hotspots.js?v=e86f045ca0f4182c136ab6c4a231e49ec9a80925f7289d3901b780957d11f196';
import { useDetails } from './viewer-inspection.js?v=a0cac2f28dad113c6a6ad09168cb1ebc889cadae59e09718c9a7bd02ad90184a';
import { issuesView } from './viewer-issues.js?v=551e1a21873d66929cf9bcc0e420db2a5b91aa5108be3ffe0e4f9602e763ba57';
import { metricsView } from './viewer-metrics-view.js?v=d5c5df13fedfc94a87702bd32d0f97a6b4d6aab25a42b8f7cfcf240c1ae899d4';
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
