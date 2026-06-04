/** Tauri plugin-updater shim — no updates in browser context. */
export type Update = null;

export async function check(): Promise<null> {
	return null;
}
