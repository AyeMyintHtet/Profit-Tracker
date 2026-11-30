import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  base: './',
  plugins: [
    react(),
    VitePWA({
      manifest: false,
      injectRegister: 'script-defer',
      registerType: 'prompt',
      workbox: {
        globPatterns: ['**/*.{html,js,css,woff,woff2,svg,png,jpg,webmanifest}'],
        navigateFallback: 'index.html',
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: false,
      },
    }),
  ],
})
