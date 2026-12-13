import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// O build gera um único index.html, que abre com dois cliques (modo demonstração).
// O dist/ vai para o Git, por isso o build NUNCA lê as variáveis VITE_ do .env: senão o
// endereço e a senha do broker iriam parar no GitHub. Só o "npm run dev" usa o .env.
export default defineConfig(({ command }) => ({
  plugins: [viteSingleFile()],
  envPrefix: command === 'build' ? 'SOMENTE_DEV_' : 'VITE_',
}));
