/**
 * The open-note guard (design section 11 step 2): before an operation, save every open file view and empty
 * its tab in place, so no editor holds or writes a file while it is replaced; afterwards, put each tab back.
 * Emptying in place, rather than closing, keeps the user's layout.
 */
import { FileView, TextFileView, type App, type ViewState, type WorkspaceLeaf } from 'obsidian';

export async function guardOpenFiles(app: App): Promise<() => Promise<void>> {
	const guarded: Array<{ leaf: WorkspaceLeaf; state: ViewState }> = [];
	app.workspace.iterateAllLeaves((leaf) => {
		if (leaf.view instanceof FileView && leaf.view.file) guarded.push({ leaf, state: leaf.getViewState() });
	});
	for (const { leaf } of guarded) if (leaf.view instanceof TextFileView) await leaf.view.save();
	for (const { leaf } of guarded) await leaf.setViewState({ type: 'empty' });

	return async () => {
		const open = new Set<WorkspaceLeaf>();
		app.workspace.iterateAllLeaves((leaf) => {
			open.add(leaf);
		});
		for (const { leaf, state } of guarded) {
			// A tab closed meanwhile stays closed; a file that is gone can't come back.
			if (!open.has(leaf)) continue;
			try {
				await leaf.setViewState({ ...state, active: false });
			} catch (e) {
				console.error('StillCrypt: could not reopen a tab', e);
			}
		}
	};
}
