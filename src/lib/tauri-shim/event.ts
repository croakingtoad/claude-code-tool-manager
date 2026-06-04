/** Tauri event shim — no-op stubs for browser context. */

export type UnlistenFn = () => void;

export function listen(
	_event: string,
	_handler: (e: unknown) => void
): Promise<UnlistenFn> {
	return Promise.resolve(() => {});
}

export function emit(_event: string, _payload?: unknown): Promise<void> {
	return Promise.resolve();
}
