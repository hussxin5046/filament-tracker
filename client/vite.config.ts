import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// The API the dev server forwards to. Set API_PORT to run a second copy next to one already on 4000.
const apiPort = process.env.API_PORT ?? '4000';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'icon-maskable.svg'],
      manifest: {
        name: 'Wrkbench',
        short_name: 'Wrkbench',
        description: 'Workshop inventory and maintenance manager',
        theme_color: '#14171a',
        background_color: '#eceef0',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'icon-maskable.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
        ],
      },
      workbox: {
        importScripts: ['push.js'],
        navigateFallbackDenylist: [/^\/api\//, /^\/socket\.io\//],
        // Self-hosted fonts go into the offline cache too; only the Latin subsets, to keep it small.
        globPatterns: ['**/*.{js,css,html,svg}', '**/*latin*.woff2'],
      },
    }),
  ],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': `http://localhost:${apiPort}`,
      '/socket.io': { target: `http://localhost:${apiPort}`, ws: true },
    },
  },
});
