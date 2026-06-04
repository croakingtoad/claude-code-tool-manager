/**
 * Tauri invoke shim — translates Tauri IPC calls to HTTP POST requests.
 *
 * Each command is dispatched to `POST /api/<command>` with a JSON body.
 * The backend must accept `Content-Type: application/json` and return JSON.
 *
 * Commands in CLIENT_SIDE_COMMANDS are handled locally — no backend call —
 * for cases where the original Tauri command opened a native UI element
 * (file picker, dialog) that has no server-side equivalent.
 */
const CLIENT_SIDE_COMMANDS: Record<string, (args?: Record<string, unknown>) => Promise<unknown>> = {
	browse_for_project: async () => {
		const path = window.prompt('Enter the full path to the project directory:');
		return path?.trim() || null;
	}
};

export async function invoke<T = unknown>(
	command: string,
	args?: Record<string, unknown>
): Promise<T> {
	if (command in CLIENT_SIDE_COMMANDS) {
		return CLIENT_SIDE_COMMANDS[command](args) as Promise<T>;
	}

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
