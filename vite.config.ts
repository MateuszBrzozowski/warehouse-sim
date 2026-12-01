import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 3002,
    strictPort: true,
    // Na dysku Z: systemowe powiadomienia o zmianach plików bywają gubione i Vite serwował
    // starą wersję modułów. Odpytywanie co 300 ms działa na każdym dysku.
    watch: { usePolling: true, interval: 300 },
  },
  build: {
    // PixiJS sam waży ok. 500 kB; dla gry ładowanej raz to w porządku.
    chunkSizeWarningLimit: 1000,
  },
  preview: {
    port: 3002,
    strictPort: true,
  },
})
