import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// Logística TEST: React se carga desde jsDelivr (import map en index.html) para que el index_test.html sea liviano.
// Mismas versiones que package.json (19.3.1).
export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile()],
  build: {
    rollupOptions: {
      external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
    },
  },
})
