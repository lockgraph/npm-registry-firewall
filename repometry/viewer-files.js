import { diagnosticsView } from './viewer-diagnostics.js?v=13b904d261537d25a17c3f09c3b168c9a3f22ef2257bf04cd4c446b97db104cb';
import { parentPath } from './viewer-dom.js?v=4487a6d427fff1e109e831781aac5d7e19dcd25b76db10d6c00dcdd6ea8858bd';
import { fileView } from './viewer-file-source.js?v=7cecba27ec2edaf300da6be64fcb058e98a4bada521e0bc5ae2099b6af296414';
import { hotspotView } from './viewer-hotspots.js?v=251d924b6253a5bed3fe77c7bc0d5cf55cc2a9abe049a38d8c751b2d92bc73d7';
import { useDetails } from './viewer-inspection.js?v=7be4e79f12d6321536cba117a7232adfa03928a89f4b8603ccb323414ab45129';
import { issuesView } from './viewer-issues.js?v=d9279912342a2405219b8fb40118c77922290336e6d392669fbe0e68221a36ae';
import { metricsView } from './viewer-metrics-view.js?v=260f7c51169990f31072e2e96451ad124b093d650f11ff7e911b6412175ade76';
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
