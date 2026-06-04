/** Tauri app shim — returns a fixed version string in browser context. */
export function getVersion(): Promise<string> {
	return Promise.resolve('web');
}
