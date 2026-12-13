/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// O build gera um único index.html, que abre com dois cliques (modo demonstração).
// O dist/ vai para o Git, por isso o build NUNCA lê as variáveis VITE_ do .env: senão o
// endereço do broker iria parar no GitHub. Só o "npm run dev" usa o .env.
// Senha não entra em build nenhum: o usuário e a senha são digitados na tela de login.
// Exceção: "npm run build:servidor" (modo "servidor") é feito no servidor que publica a
// interface. Ele lê o .env e grava em dist-servidor/, que fica fora do Git.
export default defineConfig(({ command, mode }) => ({
  plugins: [viteSingleFile()],
  build: { outDir: mode === 'servidor' ? 'dist-servidor' : 'dist' },
  // A sessão do WhatsApp (o Chrome tranca esses arquivos: EBUSY no Windows) e o estado que a
  // central grava não fazem parte da página: vigiá-los só gera erro e trabalho à toa.
  server: { watch: { ignored: ['**/.wwebjs_auth/**', '**/.wwebjs_cache/**', '**/dados/**'] } },
  envPrefix: command === 'build' && mode !== 'servidor' ? 'SOMENTE_DEV_' : 'VITE_',
  // Os testes montam horários como "08:02" no fuso da máquina e conferem as mensagens no
  // horário da Bahia. Fixando o fuso, passam igual no PC e no servidor (que roda em UTC).
  test: { env: { TZ: 'America/Bahia' } },
}));
