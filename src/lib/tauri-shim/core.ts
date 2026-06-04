/**
 * Tauri invoke shim — translates Tauri IPC calls to HTTP POST requests.
 *
 * Each command is dispatched to `POST /api/<command>` with a JSON body.
 * The backend must accept `Content-Type: application/json` and return JSON.
 */
export async function invoke<T = unknown>(
	command: string,
	args?: Record<string, unknown>
): Promise<T> {
	const res = await fetch(`/api/${command}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: args ? JSON.stringify(args) : '{}'
	});

	if (!res.ok) {
		const err = await res.json().catch(() => ({ error: res.statusText }));
		throw new Error((err as { error?: string }).error ?? `Command ${command} failed: ${res.status}`);
	}

	return res.json() as Promise<T>;
}

/** Type alias kept for compatibility with test helpers that import it. */
export type InvokeArgs = Record<string, unknown>;
