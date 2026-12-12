// A central é a única dona do estado: aplica as regras, manda alarmes à caixa, gera os avisos de
// WhatsApp e publica cada mudança para todas as telas abertas. Sem MQTT e sem disco aqui:
// roda em Node (servicos/central.ts) e, no modo demonstração, dentro do navegador.
import type { AcaoMsg } from './contrato';
import * as r from './regras';
import type { Transporte } from './transporte';
import type { Estado } from './tipos';

export interface OpcoesCentral {
  estado: Estado;
  dispositivo: Transporte; // caixa e serviço de WhatsApp
  agora: () => number;
  /** Chamado a cada mudança do estado (e só quando muda). */
  publicar(e: Estado): void;
}

export interface Central {
  readonly estado: Estado;
  iniciar(): void;
  tique(): void;
  /** Aplica um pedido do app. Devolve a mensagem de erro, ou null se deu certo. */
  acao(a: AcaoMsg): string | null;
}

const BLOQUEIOS: Record<Exclude<r.Bloqueio, null>, string> = {
  offline: 'A caixa está offline.',
  fora_do_dia: 'Esse remédio não é tomado hoje.',
  ja_processada: 'Essa dose já foi atendida hoje.',
  sem_estoque: 'A divisória está sem comprimidos.',
};

export function criarCentral(o: OpcoesCentral): Central {
  const e = o.estado;
  let publicado = '';
  let sequencia = 0;

  const alertar = (numero: number) =>
    o.dispositivo.enviar({ tipo: 'alertar', divisoria: numero, doseId: r.doseId(e, numero) });

  /** Entrega os avisos da fila ao serviço de WhatsApp, se ele estiver no ar. */
  function despachar() {
    if (e.whatsapp === 'desligado') return; // sem assinante a mensagem MQTT se perderia
    for (const a of r.avisosParaEnviar(e, o.agora())) {
      if (o.dispositivo.avisar(a)) r.avisoEntregue(e, a.id);
    }
  }

  function mudou() {
    despachar();
    const json = JSON.stringify(e);
    if (json === publicado) return;
    publicado = json;
    o.publicar(e);
  }

  function tique() {
    const agora = o.agora();
    r.virarDia(e, agora);
    r.verificarPerdidas(e, agora);
    for (const d of r.dosesParaAlertar(e, agora)) alertar(d.numero);
    mudou();
  }

  function aplicar(a: AcaoMsg): string | null {
    const pessoa = 'pessoa' in a ? e.pessoas.find((p) => p.id === a.pessoa) : undefined;
    switch (a.tipo) {
      case 'lembrar': {
        if (!e.divisorias.some((d) => d.numero === a.divisoria)) return 'Essa divisória não tem remédio cadastrado.';
        const bloqueio = r.bloqueioDeAlerta(e, a.divisoria);
        if (bloqueio) return BLOQUEIOS[bloqueio];
        alertar(a.divisoria);
        return null;
      }
      case 'cadastrar':
        return r.cadastrarRemedio(e, a.dados, o.agora());
      case 'ativar_pessoa':
        if (!pessoa) return 'Pessoa não encontrada.';
        pessoa.ativo = a.valor;
        return null;
      case 'privacidade':
        if (!pessoa) return 'Pessoa não encontrada.';
        if (pessoa.proprietario) return 'A proprietária sempre recebe o nome do remédio.';
        pessoa.privado = a.valor;
        return null;
      case 'regra':
        if (a.evento === 'lembrete' && a.quem === 'parentes') return '"Hora da dose" é só para a proprietária.';
        e.regras[a.evento][a.quem] = a.valor;
        return null;
      case 'adicionar_pessoa': {
        const nome = a.nome.trim();
        if (!nome) return 'Informe o nome.';
        if (!a.telefone.trim()) return 'Informe o telefone.';
        if (e.pessoas.length >= 20) return 'Limite de 20 pessoas.';
        e.pessoas.push({
          id: `p${o.agora().toString(36)}${(sequencia++).toString(36)}`, nome, papel: a.papel.trim(),
          telefone: a.telefone.trim(), proprietario: false, ativo: true, privado: a.privado,
        });
        return null;
      }
    }
  }

  return {
    estado: e,
    iniciar() {
      o.dispositivo.conectar({
        online: (v) => { r.definirOnline(e, v, o.agora()); mudou(); },
        status: (s) => { r.aplicarStatus(e, s); mudou(); },
        evento: (ev) => { r.aplicarEvento(e, ev, o.agora()); mudou(); },
        whatsapp: (s) => { e.whatsapp = s; mudou(); },
        // A central perdeu o broker: não sabe da caixa, mas também não acusa "caixa offline" por isso.
        semConexao: () => { e.dispositivo.online = false; e.whatsapp = 'desligado'; mudou(); },
      });
      tique();
    },
    tique,
    acao(a) {
      const erro = aplicar(a);
      if (!erro && a.tipo === 'cadastrar') tique(); // a dose nova pode já estar na janela de alarme
      else mudou();
      return erro;
    },
  };
}
