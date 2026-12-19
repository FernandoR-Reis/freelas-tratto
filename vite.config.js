import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// Duas páginas: o app do gerente (index.html) e o ponto do colaborador (ponto.html).
const page = name => fileURLToPath(new URL(name, import.meta.url));
export default defineConfig({
  build: { rollupOptions: { input: { main: page('index.html'), ponto: page('ponto.html') } } }
});
