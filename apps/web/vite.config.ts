import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: false,
      includeAssets: ['logo.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'PED Grana',
        short_name: 'PED Grana',
        description: 'Finanças pessoais',
        lang: 'pt-BR',
        theme_color: '#0F5D4B',
        background_color: '#F5F7F5',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // A versão nova assume as abas abertas na hora (sem isto o "controllerchange" não vinha e o app
        // seguia na versão antiga até ser fechado de vez).
        skipWaiting: true,
        clientsClaim: true,
        // Só a casca do app fica em cache; respostas da API (dados financeiros) nunca são guardadas.
        navigateFallbackDenylist: [/^\/api\//, /^\/privacidade/, /^\/privacy/],
        runtimeCaching: [],
      },
    }),
  ],
  server: { proxy: { '/api': 'http://127.0.0.1:8080' } },
  test: { environment: 'jsdom' },
});
