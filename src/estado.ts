// Validação do estado que chega pela rede (app) ou do disco (central).
// O app desenha a tela com esses dados: nada é usado sem passar por aqui.
import { lerAviso, lerStatusWhatsApp, TOTAL_DIVISORIAS } from './contrato';
import type { Divisoria, Estado, Pessoa, Registro, Regras, StatusDose } from './tipos';

type Obj = Record<string, unknown>;
const obj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length <= max;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const int = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const bool = (v: unknown): v is boolean => typeof v === 'boolean';
const HORARIO = /^([01]\d|2[0-3]):[0-5]\d$/;
const STATUS: readonly string[] = ['pendente', 'alertando', 'tomada', 'perdida'];
const REGISTROS: readonly string[] = ['tomada', 'perdida', 'estoque', 'offline'];

function lerDivisoria(v: unknown): Divisoria | null {
  if (!obj(v) || !int(v.numero, 1, TOTAL_DIVISORIAS) || !str(v.remedio, 40) || !str(v.dosagem, 20)) return null;
  if (!str(v.horario) || !HORARIO.test(v.horario) || !int(v.quantidade, 0, 999) || !int(v.capacidade, 1, 999)) return null;
  if (v.desde !== undefined && !num(v.desde)) return null;
  const dias = v.dias;
  if (!Array.isArray(dias) || !dias.length || !dias.every((x) => int(x, 0, 6)) || new Set(dias).size !== dias.length) return null;
  const d: Divisoria = {
    numero: v.numero, remedio: v.remedio, dosagem: v.dosagem, horario: v.horario,
    quantidade: v.quantidade, capacidade: v.capacidade, dias: [...(dias as number[])],
  };
  if (v.desde !== undefined) d.desde = v.desde;
  return d;
}

function lerPessoa(v: unknown): Pessoa | null {
  if (!obj(v) || !str(v.id, 40) || !str(v.nome, 60) || !str(v.papel, 40) || !str(v.telefone, 30)) return null;
  if (!bool(v.proprietario) || !bool(v.ativo) || !bool(v.privado)) return null;
  return { id: v.id, nome: v.nome, papel: v.papel, telefone: v.telefone, proprietario: v.proprietario, ativo: v.ativo, privado: v.privado };
}

function lerRegistro(v: unknown): Registro | null {
  if (!obj(v) || !str(v.tipo) || !REGISTROS.includes(v.tipo) || !str(v.titulo) || !str(v.detalhe) || !num(v.em)) return null;
  if (!Array.isArray(v.avisados) || !v.avisados.every((n) => str(n, 60))) return null;
  const r: Registro = { tipo: v.tipo as Registro['tipo'], titulo: v.titulo, detalhe: v.detalhe, em: v.em, avisados: v.avisados as string[] };
  if (v.dia !== undefined || v.dose !== undefined) {
    const d = v.dose;
    if (!str(v.dia) || !/^\d{4}-\d\d-\d\d$/.test(v.dia)) return null;
    if (!obj(d) || !int(d.divisoria, 1, TOTAL_DIVISORIAS) || !str(d.remedio, 40) || !str(d.dosagem, 20)) return null;
    if (!str(d.horario) || !HORARIO.test(d.horario)) return null;
    r.dia = v.dia;
    r.dose = { divisoria: d.divisoria, remedio: d.remedio, dosagem: d.dosagem, horario: d.horario };
  }
  return r;
}

function lerRegras(v: unknown): Regras | null {
  if (!obj(v)) return null;
  const r: Partial<Regras> = {};
  for (const ev of ['lembrete', 'tomada', 'perdida', 'offline'] as const) {
    const x = v[ev];
    if (!obj(x) || !bool(x.proprietario) || !bool(x.parentes)) return null;
    r[ev] = { proprietario: x.proprietario, parentes: x.parentes };
  }
  return r as Regras;
}

/** Devolve o estado validado, ou null se faltar algo que a tela usa. */
export function lerEstado(v: unknown): Estado | null {
  if (!obj(v) || !str(v.dia) || !/^\d{4}-\d\d-\d\d$/.test(v.dia) || !num(v.iniciadoEm)) return null;
  const lista = <T>(x: unknown, ler: (y: unknown) => T | null, max: number): T[] | null => {
    if (!Array.isArray(x) || x.length > max) return null;
    const saida = x.map(ler);
    return saida.every((y) => y !== null) ? (saida as T[]) : null;
  };
  const divisorias = lista(v.divisorias, lerDivisoria, TOTAL_DIVISORIAS);
  const pessoas = lista(v.pessoas, lerPessoa, 20);
  const historico = lista(v.historico, lerRegistro, 100);
  const saida = lista(v.saida, (a) => lerAviso(JSON.stringify(a)), 50);
  const regras = lerRegras(v.regras);
  const d = v.dispositivo;
  if (!divisorias || !pessoas || !historico || !saida || !regras) return null;
  if (!obj(d) || !bool(d.online) || !num(d.rssi) || !bool(d.tampaAberta)) return null;
  if (new Set(divisorias.map((x) => x.numero)).size !== divisorias.length) return null;
  if (pessoas.filter((p) => p.proprietario).length !== 1) return null; // a tela supõe uma proprietária

  if (!obj(v.doses)) return null;
  const doses: Record<number, StatusDose> = {};
  for (const [k, s] of Object.entries(v.doses)) {
    if (!int(Number(k), 1, TOTAL_DIVISORIAS) || !str(s) || !STATUS.includes(s)) return null;
    doses[Number(k)] = s as StatusDose;
  }
  if (!divisorias.every((x) => doses[x.numero])) return null; // toda divisória tem o status do dia

  return {
    dia: v.dia, iniciadoEm: v.iniciadoEm, divisorias, doses, pessoas, regras, historico,
    dispositivo: { online: d.online, rssi: d.rssi, tampaAberta: d.tampaAberta },
    saida, whatsapp: str(v.whatsapp) ? lerStatusWhatsApp(v.whatsapp) : 'desligado',
  };
}

/**
 * Estado lido do disco quando a central (re)inicia: atualiza formatos antigos, marca a caixa
 * e o WhatsApp como desconectados até chegar a informação real, e reinicia a contagem de
 * doses perdidas (o que venceu com a central desligada não é acusado).
 */
export function restaurarEstado(bruto: unknown, agora: number): Estado | null {
  if (!obj(bruto)) return null;
  const b = structuredClone(bruto) as Obj;
  b.saida = Array.isArray(b.saida) ? b.saida.filter((a) => obj(a) && 'paciente' in a) : [];
  if (obj(b.regras)) b.regras.lembrete ??= { proprietario: true, parentes: false };
  if (Array.isArray(b.pessoas)) for (const p of b.pessoas) if (obj(p)) p.privado ??= false;
  if (Array.isArray(b.divisorias)) {
    b.divisorias = b.divisorias.filter((d) => !obj(d) || !num(d.numero) || d.numero <= TOTAL_DIVISORIAS);
    for (const d of b.divisorias as unknown[]) if (obj(d)) d.dias ??= [0, 1, 2, 3, 4, 5, 6]; // antes, todo remédio era diário
  }
  if (obj(b.doses)) for (const k of Object.keys(b.doses)) if (Number(k) > TOTAL_DIVISORIAS) delete b.doses[k];
  if (obj(b.dispositivo)) b.dispositivo.online = false;
  b.whatsapp = 'desligado';
  b.iniciadoEm = agora;
  return lerEstado(b);
}
