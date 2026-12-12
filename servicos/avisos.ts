// Parte pura do serviço de WhatsApp: sem MQTT e sem navegador, para poder ser testada.
import { AVISO_VALIDADE_MS, type AvisoMsg, type Destinatario } from '../src/contrato';

/**
 * Converte o telefone digitado no app para o formato do WhatsApp (só dígitos, com DDI).
 * Sem "+" no começo, assume Brasil (55). Devolve null se não parecer um telefone.
 */
export function normalizarTelefone(telefone: string): string | null {
  const digitos = telefone.replace(/\D/g, '');
  if (telefone.trim().startsWith('+')) return digitos.length >= 10 && digitos.length <= 15 ? digitos : null;
  if (/^55[1-9]\d{9,10}$/.test(digitos)) return digitos; // já com DDI
  const nacional = digitos.replace(/^0/, ''); // "071 9..." → "71 9..."
  return /^[1-9]\d{9,10}$/.test(nacional) ? `55${nacional}` : null;
}

const horaDe = (ms: number, fusoHorario?: string) =>
  new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: fusoHorario });

/** Mensagens para a proprietária, que é quem toma os remédios. */
function paraProprietaria(a: AvisoMsg, nome: string, hora: string): string | null | undefined {
  const d = a.dose;
  switch (a.tipo) {
    case 'lembrete':
      return d && `💊 Hora do remédio, ${nome}!\n${d.remedio} ${d.dosagem} · divisória ${d.divisoria}\nAbra a tampa da caixa para confirmar.`;
    case 'tomada':
      return d && `✅ Registrado às ${hora}: ${d.remedio} ${d.dosagem} (divisória ${d.divisoria}).`;
    case 'perdida':
      return d && `⚠️ ${nome}, a caixa não foi aberta para o remédio das ${d.horario}: ${d.remedio} ${d.dosagem}.\n`
        + 'Se tiver dúvida se já tomou, não repita a dose. Pergunte ao médico ou ao farmacêutico.';
    case 'offline':
      return `📡 A caixa está sem Wi-Fi desde ${hora}. Os lembretes por horário não vão tocar até ela reconectar.`;
    case 'estoque':
      return d && `📦 Restam ${d.quantidade} comprimidos de ${d.remedio} (divisória ${d.divisoria}). Providencie a reposição.`;
  }
}

/**
 * Mensagens para os acompanhantes. O nome do remédio é dado de saúde: com "privado",
 * a mensagem cita só "a dose das HH:MM".
 */
function paraAcompanhante(a: AvisoMsg, privado: boolean, hora: string): string | null | undefined {
  const d = a.dose;
  const p = a.paciente.nome;
  switch (a.tipo) {
    case 'lembrete':
      return null; // "Hora da dose" é só para a proprietária
    case 'tomada':
      return d && (privado
        ? `✅ ${p} abriu a caixa às ${hora} para a dose das ${d.horario}.`
        : `✅ ${p} abriu a caixa às ${hora} para o remédio ${d.remedio}.`);
    case 'perdida':
      return d && `⚠️ ${p} não abriu a caixa de remédios para a dose das ${d.horario}${privado ? '' : ` (${d.remedio})`}.`
        + (a.paciente.telefone.trim() ? `\nVale ligar para confirmar: ${a.paciente.telefone}` : '');
    case 'offline':
      return `📡 A caixa de remédios de ${p} está offline desde ${hora}. Os lembretes podem não ter tocado. Vale confirmar com ${p}.`;
    case 'estoque':
      return d && (privado
        ? `📦 Está acabando o remédio de ${p} da dose das ${d.horario}: restam ${d.quantidade} comprimidos.`
        : `📦 Está acabando o remédio ${d.remedio} de ${p}: restam ${d.quantidade} comprimidos.`);
  }
}

/** Texto do WhatsApp para um destinatário, ou null se esse aviso não é para ele. */
export function textoDoAviso(a: AvisoMsg, para: Destinatario, fusoHorario?: string): string | null {
  const hora = horaDe(a.em, fusoHorario);
  return (para.proprietario ? paraProprietaria(a, para.nome, hora) : paraAcompanhante(a, para.privado, hora)) ?? null;
}

export type Resultado = 'enviado' | 'sem_whatsapp';

export interface Enviador {
  enviar(numero: string, texto: string): Promise<Resultado>;
}

interface Pendente {
  avisoId: string;
  numero: string;
  nome: string;
  texto: string;
  tentativas: number;
}

export interface OpcoesDespachante {
  maxPorJanela?: number; // limite de mensagens por janela (evita spam e bloqueio do número)
  janelaMs?: number;
  intervaloMs?: number; // pausa entre mensagens
  maxTentativas?: number;
  fusoHorario?: string;
  relogio?: () => number;
  esperar?: (ms: number) => Promise<void>;
  log?: (linha: string) => void;
}

/** Fila de envio: ignora avisos repetidos ou vencidos e respeita um limite de mensagens. */
export class Despachante {
  pronto = false; // o WhatsApp está conectado
  private readonly fila: Pendente[] = [];
  private readonly vistos: string[] = [];
  private readonly envios: number[] = [];
  private rodando: Promise<void> | null = null;
  private readonly o: Required<Omit<OpcoesDespachante, 'fusoHorario'>> & { fusoHorario?: string };

  constructor(private readonly enviador: Enviador, opcoes: OpcoesDespachante = {}) {
    this.o = {
      maxPorJanela: 20, janelaMs: 10 * 60_000, intervaloMs: 1500, maxTentativas: 3,
      relogio: Date.now, esperar: (ms) => new Promise((r) => setTimeout(r, ms)), log: console.log,
      ...opcoes,
    };
  }

  get pendentes(): number {
    return this.fila.length;
  }

  /** Põe na fila uma mensagem por destinatário. Devolve quantas entraram. */
  receber(a: AvisoMsg): number {
    if (this.vistos.includes(a.id)) {
      this.o.log(`[AVISO] ${a.id} repetido, ignorado`);
      return 0;
    }
    this.vistos.push(a.id);
    if (this.vistos.length > 500) this.vistos.shift();
    if (this.o.relogio() - a.em > AVISO_VALIDADE_MS) {
      this.o.log(`[AVISO] ${a.id} tem mais de 6 h, não será enviado`);
      return 0;
    }
    const numeros = new Set<string>();
    for (const c of a.destinatarios) {
      const numero = normalizarTelefone(c.telefone);
      if (!numero) { this.o.log(`[ERRO] telefone inválido de ${c.nome}: "${c.telefone}"`); continue; }
      const texto = textoDoAviso(a, c, this.o.fusoHorario);
      if (!texto || numeros.has(numero)) continue;
      numeros.add(numero);
      this.fila.push({ avisoId: a.id, numero, nome: c.nome, texto, tentativas: 0 });
    }
    return numeros.size;
  }

  /** Envia a fila em ordem, uma mensagem por vez. Chamadas simultâneas esperam a mesma rodada. */
  processar(): Promise<void> {
    this.rodando ??= this.rodada().finally(() => { this.rodando = null; });
    return this.rodando;
  }

  private async rodada() {
    while (this.pronto && this.fila.length) {
      const agora = this.o.relogio();
      while (this.envios.length && agora - this.envios[0]! > this.o.janelaMs) this.envios.shift();
      if (this.envios.length >= this.o.maxPorJanela) {
        this.o.log(`[AVISO] limite de ${this.o.maxPorJanela} mensagens atingido; ${this.fila.length} na fila`);
        return;
      }
      const p = this.fila[0]!;
      try {
        const r = await this.enviador.enviar(p.numero, p.texto);
        this.fila.shift();
        if (r === 'enviado') {
          this.envios.push(this.o.relogio());
          this.o.log(`[OK] ${p.avisoId} → ${p.nome} (${p.numero})`);
        } else {
          this.o.log(`[ERRO] ${p.nome} (${p.numero}) não tem WhatsApp`);
        }
      } catch (erro) {
        p.tentativas++;
        const desistiu = p.tentativas >= this.o.maxTentativas;
        if (desistiu) this.fila.shift();
        this.o.log(`[ERRO] falha ao enviar para ${p.nome}: ${String(erro)}${desistiu ? ' (desistindo)' : ''}`);
        if (!desistiu) return; // tenta de novo na próxima rodada
      }
      if (this.fila.length) await this.o.esperar(this.o.intervaloMs);
    }
  }
}
