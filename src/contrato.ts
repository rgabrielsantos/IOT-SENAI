// Contrato MQTT entre caixa (firmware ou simulador), central, serviço de WhatsApp e app.
// Se mudar os tópicos da caixa, mude também no firmware.
import type { EventoAviso } from './tipos';

export const topicos = (id: string) => ({
  online: `dispenser/${id}/online`, // "1" | "0" (retido; "0" é o Last Will)
  status: `dispenser/${id}/status`, // StatusMsg (retido)
  evento: `dispenser/${id}/evento`, // EventoMsg
  comando: `dispenser/${id}/comando`, // ComandoMsg
  aviso: `dispenser/${id}/aviso`, // AvisoMsg: central → serviço de WhatsApp
  whatsapp: `dispenser/${id}/whatsapp`, // StatusWhatsApp (retido; "desligado" é o Last Will)
  central: `dispenser/${id}/central`, // "1" | "0" (retido; "0" é o Last Will da central)
  estado: `dispenser/${id}/estado`, // Estado completo, publicado pela central a cada mudança (retido)
  acao: `dispenser/${id}/acao`, // AcaoMsg: app → central
  resposta: `dispenser/${id}/resposta`, // RespostaMsg: central → app
});

export interface DadosCadastro {
  numero: number;
  remedio: string;
  dosagem: string;
  horario: string;
  quantidade: number;
  capacidade: number;
  dias: number[]; // 0 = domingo ... 6 = sábado
}

/** O que o usuário pode fazer no app. A central valida e aplica; o app só pede. */
export type AcaoMsg = { id: string } & (
  | { tipo: 'lembrar'; divisoria: number }
  | { tipo: 'cadastrar'; dados: DadosCadastro }
  | { tipo: 'ativar_pessoa'; pessoa: string; valor: boolean }
  | { tipo: 'privacidade'; pessoa: string; valor: boolean }
  | { tipo: 'regra'; evento: EventoAviso; quem: 'proprietario' | 'parentes'; valor: boolean }
  | { tipo: 'adicionar_pessoa'; nome: string; papel: string; telefone: string; privado: boolean }
);
type SemId<T> = T extends unknown ? Omit<T, 'id'> : never;
export type Pedido = SemId<AcaoMsg>;

export interface RespostaMsg {
  id: string;
  erro: string | null;
}

/** O protótipo físico tem 4 divisórias; o firmware recusa comandos fora de 1..4 (TOTAL_DIVISORIAS lá também). */
export const TOTAL_DIVISORIAS = 4;

export interface StatusMsg {
  rssi: number;
  tampaAberta: boolean;
}

export interface EventoMsg {
  tipo: 'alertando' | 'aberta'; // alarme começou | tampa aberta durante o alarme
  divisoria: number;
  doseId: string;
}

export interface ComandoMsg {
  tipo: 'alertar';
  divisoria: number;
  doseId: string; // "AAAA-MM-DD:divisoria". O app repete até receber "alertando".
}

export type TipoAviso = 'lembrete' | 'tomada' | 'perdida' | 'estoque' | 'offline';

export interface DadosDose {
  remedio: string;
  dosagem: string;
  divisoria: number;
  horario: string; // "HH:MM" programado
  quantidade: number; // comprimidos restantes
}

export interface Destinatario {
  nome: string;
  telefone: string;
  proprietario: boolean; // recebe o modelo da proprietária; os demais, o dos acompanhantes
  privado: boolean; // a mensagem cita "a dose das HH:MM" em vez do nome do remédio
}

/** O app manda só dados; o texto é montado pelo serviço (servicos/avisos.ts). */
export interface AvisoMsg {
  id: string; // mesmo aviso repetido (QoS 1, duas abas abertas) tem o mesmo id
  tipo: TipoAviso;
  em: number; // timestamp em ms
  paciente: { nome: string; telefone: string }; // quem toma os remédios (a proprietária)
  dose?: DadosDose; // ausente em "offline"
  destinatarios: Destinatario[];
}

export type StatusWhatsApp = 'iniciando' | 'aguardando_qr' | 'conectado' | 'desligado';

/** Avisos mais velhos que isso não são enviados (ex.: app ficou fechado com aviso na fila). */
export const AVISO_VALIDADE_MS = 6 * 60 * 60_000;
export const MAX_DESTINATARIOS = 10;
const TIPOS_AVISO: readonly string[] = ['lembrete', 'tomada', 'perdida', 'estoque', 'offline'];

function objeto(texto: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(texto);
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function lerStatus(texto: string): StatusMsg | null {
  const o = objeto(texto);
  if (!o || typeof o.rssi !== 'number' || typeof o.tampaAberta !== 'boolean') return null;
  return { rssi: o.rssi, tampaAberta: o.tampaAberta };
}

export function lerEvento(texto: string): EventoMsg | null {
  const o = objeto(texto);
  if (!o || typeof o.divisoria !== 'number' || typeof o.doseId !== 'string') return null;
  if (o.tipo !== 'alertando' && o.tipo !== 'aberta') return null;
  return { tipo: o.tipo, divisoria: o.divisoria, doseId: o.doseId };
}

export function lerComando(texto: string): ComandoMsg | null {
  const o = objeto(texto);
  if (!o || o.tipo !== 'alertar' || typeof o.divisoria !== 'number' || typeof o.doseId !== 'string') return null;
  if (!Number.isInteger(o.divisoria) || o.divisoria < 1 || o.divisoria > TOTAL_DIVISORIAS) return null; // como o firmware
  return { tipo: 'alertar', divisoria: o.divisoria, doseId: o.doseId };
}

const texto = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const inteiro = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

function lerDose(v: unknown): DadosDose | null {
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!texto(o.remedio, 40) || !texto(o.dosagem, 20)) return null;
  if (typeof o.horario !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(o.horario)) return null;
  if (!inteiro(o.divisoria, 1, TOTAL_DIVISORIAS) || !inteiro(o.quantidade, 0, 999)) return null;
  return { remedio: o.remedio, dosagem: o.dosagem, divisoria: o.divisoria, horario: o.horario, quantidade: o.quantidade };
}

export function lerAviso(texto_: string): AvisoMsg | null {
  const o = objeto(texto_);
  if (!o || !texto(o.id, 80) || typeof o.tipo !== 'string' || !TIPOS_AVISO.includes(o.tipo)) return null;
  if (typeof o.em !== 'number' || !Number.isFinite(o.em)) return null;
  const pac = o.paciente as Record<string, unknown> | null;
  if (typeof pac !== 'object' || pac === null || !texto(pac.nome, 60) || typeof pac.telefone !== 'string' || pac.telefone.length > 30) return null;
  const tipo = o.tipo as TipoAviso;
  const dose = tipo === 'offline' ? undefined : lerDose(o.dose);
  if (dose === null) return null; // todo aviso de dose precisa dos dados da dose
  if (!Array.isArray(o.destinatarios) || o.destinatarios.length > MAX_DESTINATARIOS) return null;
  const destinatarios: Destinatario[] = [];
  for (const c of o.destinatarios as unknown[]) {
    if (typeof c !== 'object' || c === null) return null;
    const { nome, telefone, proprietario, privado } = c as Record<string, unknown>;
    if (!texto(nome, 60) || !texto(telefone, 30) || typeof proprietario !== 'boolean' || typeof privado !== 'boolean') return null;
    destinatarios.push({ nome, telefone, proprietario, privado });
  }
  return { id: o.id, tipo, em: o.em, paciente: { nome: pac.nome, telefone: pac.telefone }, ...(dose && { dose }), destinatarios };
}

export function lerStatusWhatsApp(t: string): StatusWhatsApp {
  return t === 'iniciando' || t === 'aguardando_qr' || t === 'conectado' ? t : 'desligado';
}

const EVENTOS_AVISO: readonly string[] = ['lembrete', 'tomada', 'perdida', 'offline'];
const cadeia = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;

export function lerAcao(t: string): AcaoMsg | null {
  const o = objeto(t);
  if (!o || !texto(o.id, 64)) return null;
  const id = o.id;
  switch (o.tipo) {
    case 'lembrar':
      return inteiro(o.divisoria, 1, TOTAL_DIVISORIAS) ? { id, tipo: 'lembrar', divisoria: o.divisoria } : null;
    case 'cadastrar': {
      const d = o.dados as Record<string, unknown> | null;
      if (typeof d !== 'object' || d === null) return null;
      const { numero, remedio, dosagem, horario, quantidade, capacidade, dias } = d;
      if (typeof numero !== 'number' || typeof quantidade !== 'number' || typeof capacidade !== 'number') return null;
      if (!cadeia(remedio, 40) || !cadeia(dosagem, 20) || !cadeia(horario, 5)) return null;
      if (!Array.isArray(dias) || dias.length > 7 || !dias.every((x) => typeof x === 'number')) return null;
      return { id, tipo: 'cadastrar', dados: { numero, remedio, dosagem, horario, quantidade, capacidade, dias: dias as number[] } };
    }
    case 'ativar_pessoa':
    case 'privacidade':
      return texto(o.pessoa, 40) && typeof o.valor === 'boolean' ? { id, tipo: o.tipo, pessoa: o.pessoa, valor: o.valor } : null;
    case 'regra':
      if (typeof o.evento !== 'string' || !EVENTOS_AVISO.includes(o.evento)) return null;
      if ((o.quem !== 'proprietario' && o.quem !== 'parentes') || typeof o.valor !== 'boolean') return null;
      return { id, tipo: 'regra', evento: o.evento as EventoAviso, quem: o.quem, valor: o.valor };
    case 'adicionar_pessoa':
      if (!cadeia(o.nome, 60) || !cadeia(o.papel, 40) || !cadeia(o.telefone, 30) || typeof o.privado !== 'boolean') return null;
      return { id, tipo: 'adicionar_pessoa', nome: o.nome, papel: o.papel, telefone: o.telefone, privado: o.privado };
  }
  return null;
}

/** Só o id de um pedido que não passou na validação, para a central poder responder o erro. */
export function idDoPedido(t: string): string | null {
  const o = objeto(t);
  return o && texto(o.id, 64) ? o.id : null;
}

export function lerResposta(t: string): RespostaMsg | null {
  const o = objeto(t);
  if (!o || !texto(o.id, 64) || (o.erro !== null && !cadeia(o.erro, 300))) return null;
  return { id: o.id, erro: o.erro };
}
