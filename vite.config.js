import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// Três páginas: o app do gerente (index.html), o ponto do colaborador (ponto.html)
// e a confirmação de turno do freela (confirmar.html, servida em /confirmar/<código>).
const page = name => fileURLToPath(new URL(name, import.meta.url));
export default defineConfig({
  build: { rollupOptions: { input: { main: page('index.html'), ponto: page('ponto.html'), confirmar: page('confirmar.html') } } }
});
