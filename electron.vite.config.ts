import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    build: { rollupOptions: { external: ['node-pty'] } }
  },
  preload: {
    // Sandboxed preload scripts have to be CommonJS.
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } }
  },
  renderer: {
    root: resolve(import.meta.dirname, 'src/renderer'),
    plugins: [react()],
    worker: { format: 'es' },
    build: {
      minify: true,
      // The licences of the libraries that are bundled in, shipped with the app.
      license: { fileName: 'third-party-licenses.md' },
      rollupOptions: { input: resolve(import.meta.dirname, 'src/renderer/index.html') },
      chunkSizeWarningLimit: 1500
    }
  }
})
