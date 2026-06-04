/** Tauri plugin-process shim — maps to browser equivalents. */
export async function relaunch(): Promise<void> {
	window.location.reload();
}

export async function exit(_code?: number): Promise<void> {}
