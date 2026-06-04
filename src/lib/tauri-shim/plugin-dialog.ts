/** Tauri plugin-dialog shim — returns null (no native dialogs in browser). */
export async function save(_opts?: unknown): Promise<string | null> {
	return null;
}

export async function open(_opts?: unknown): Promise<string | string[] | null> {
	return null;
}
