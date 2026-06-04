/** Tauri plugin-shell shim — delegates to window.open in browser context. */
export function open(url: string): Promise<void> {
	window.open(url, '_blank');
	return Promise.resolve();
}
