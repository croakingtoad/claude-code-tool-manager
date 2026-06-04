import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { resolve } from 'path';

export default defineConfig({
	plugins: [tailwindcss(), sveltekit()],
	clearScreen: false,
	resolve: {
		alias: {
			'@tauri-apps/api/core': resolve('./src/lib/tauri-shim/core.ts'),
			'@tauri-apps/api/event': resolve('./src/lib/tauri-shim/event.ts'),
			'@tauri-apps/api/app': resolve('./src/lib/tauri-shim/app.ts'),
			'@tauri-apps/plugin-shell': resolve('./src/lib/tauri-shim/plugin-shell.ts'),
			'@tauri-apps/plugin-dialog': resolve('./src/lib/tauri-shim/plugin-dialog.ts'),
			'@tauri-apps/plugin-fs': resolve('./src/lib/tauri-shim/plugin-fs.ts'),
			'@tauri-apps/plugin-process': resolve('./src/lib/tauri-shim/plugin-process.ts'),
			'@tauri-apps/plugin-updater': resolve('./src/lib/tauri-shim/plugin-updater.ts'),
			'@tauri-apps/plugin-notification': resolve('./src/lib/tauri-shim/plugin-notification.ts')
		}
	},
	server: {
		host: '0.0.0.0',
		port: 5173,
		strictPort: true,
		proxy: {
			'/api': 'http://localhost:3020'
		}
	},
	preview: {
		host: '0.0.0.0',
		port: 3021,
		allowedHosts: ['cc-claudesp.tail03afd8.ts.net', 'localhost', '127.0.0.1']
	},
	envPrefix: ['VITE_'],
	build: {
		target: 'esnext',
		rollupOptions: {
			output: {
				manualChunks(id) {
					if (id.includes('lucide-svelte')) return 'icons';
				}
			}
		}
	}
});
