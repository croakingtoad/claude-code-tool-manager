/** Tauri plugin-notification shim — delegates to Web Notifications API where possible. */
export async function sendNotification(_opts: unknown): Promise<void> {}

export async function isPermissionGranted(): Promise<boolean> {
	return Notification.permission === 'granted';
}

export async function requestPermission(): Promise<string> {
	return Notification.requestPermission();
}
