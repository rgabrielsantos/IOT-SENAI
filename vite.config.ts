import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// O build gera um único index.html, que abre com dois cliques (modo demonstração).
export default defineConfig({ plugins: [viteSingleFile()] });
