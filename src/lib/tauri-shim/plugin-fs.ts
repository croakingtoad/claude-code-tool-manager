/** Tauri plugin-fs shim — no-op stubs; file I/O is handled server-side. */
export async function writeTextFile(_path: string, _content: string): Promise<void> {}

export async function readTextFile(_path: string): Promise<string> {
	return '';
}
