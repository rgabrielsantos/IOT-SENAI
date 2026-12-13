// Login do app. O usuário e a senha digitados são uma conta do broker MQTT (uma por pessoa,
// criada com mosquitto_passwd no servidor). Por isso a página não carrega senha nenhuma:
// quem não tem conta abre a página, mas não lê o estado nem pede ações à central.
import mqtt from 'mqtt';
import type { Login } from './transporte';

const CHAVE = 'dispenser.login';
const MOTIVO = 'dispenser.motivo';
const SEM_SERVIDOR = 'Não foi possível falar com o servidor. Confira a internet e tente de novo.';

export interface Sessao {
  usuario: string;
  senha: string;
}

/** Sessão salva: primeiro a desta aba, depois a do "Lembrar neste aparelho". */
export function lerSessao(): Sessao | null {
  for (const guarda of [sessionStorage, localStorage]) {
    try {
      const s: unknown = JSON.parse(guarda.getItem(CHAVE) ?? 'null');
      if (s && typeof s === 'object' && 'usuario' in s && 'senha' in s
        && typeof s.usuario === 'string' && typeof s.senha === 'string') return { usuario: s.usuario, senha: s.senha };
    } catch { /* valor estragado: trata como sem sessão */ }
  }
  return null;
}

/** "Lembrar" guarda no aparelho (sobrevive a fechar o navegador); senão, só nesta aba. */
export function salvarSessao(s: Sessao, lembrar: boolean): void {
  limparSessao();
  (lembrar ? localStorage : sessionStorage).setItem(CHAVE, JSON.stringify(s));
}

export function limparSessao(): void {
  sessionStorage.removeItem(CHAVE);
  localStorage.removeItem(CHAVE);
}

/** Recado para a tela de login depois de recarregar a página (ex.: "sua senha mudou"). */
export function guardarMotivo(texto: string | null): void {
  if (texto) sessionStorage.setItem(MOTIVO, texto);
}
export function pegarMotivo(): string | null {
  const texto = sessionStorage.getItem(MOTIVO);
  sessionStorage.removeItem(MOTIVO);
  return texto;
}

export const comoLogin = (s: Sessao): Login => ({ username: s.usuario, password: s.senha });

/** O broker recusou o usuário ou a senha? (MQTT 3.1.1: 4 e 5; MQTT 5: 134 e 135) */
export function ehRecusa(erro: unknown): boolean {
  const codigo = (erro as { code?: unknown } | null)?.code;
  return codigo === 4 || codigo === 5 || codigo === 134 || codigo === 135;
}

/**
 * Tenta entrar no broker uma vez, sem ficar tentando de novo.
 * Resolve com null se o login deu certo, ou com a mensagem para mostrar na tela.
 */
export function testarLogin(url: string, s: Sessao, esperaMs = 10_000): Promise<string | null> {
  return new Promise((resolver) => {
    const c = mqtt.connect(url, { ...comoLogin(s), reconnectPeriod: 0, connectTimeout: esperaMs });
    let acabou = false;
    const terminar = (erro: string | null) => {
      if (acabou) return;
      acabou = true;
      clearTimeout(tempo);
      c.end(true);
      resolver(erro);
    };
    const tempo = setTimeout(() => terminar(SEM_SERVIDOR), esperaMs + 1000);
    c.on('connect', () => terminar(null));
    c.on('error', (e) => terminar(ehRecusa(e) ? 'Usuário ou senha incorretos.' : SEM_SERVIDOR));
    c.on('close', () => terminar(SEM_SERVIDOR));
  });
}
