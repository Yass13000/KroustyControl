import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react-swc'

/**
 * Page d'essai « Découpage » (/decoupe.html) : construite à part, en syntaxe récente
 * (la bibliothèque vidéo en a besoin ; les téléphones et ordinateurs récents la lisent).
 * Ajoutée au dossier final sans toucher au reste.
 */
export default defineConfig({
  plugins: [react()],
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'es2022',
    rollupOptions: {
      input: 'decoupe.html',
      output: {
        entryFileNames: 'decoupe/[name]-[hash].js',
        chunkFileNames: 'decoupe/[name]-[hash].js',
        assetFileNames: 'decoupe/[name]-[hash][extname]',
      },
    },
  },
})
