// Regras de negócio puras: sem DOM e sem MQTT, para poderem ir para um backend depois.
import {
  AVISO_VALIDADE_MS, MAX_DESTINATARIOS, TOTAL_DIVISORIAS, type AvisoMsg, type DadosCadastro, type EventoMsg, type StatusMsg, type TipoAviso,
} from './contrato';
import type { Divisoria, Estado, EventoAviso, Pessoa, Registro, StatusDose } from './tipos';

export const TOLERANCIA_MIN = 30;
export const ESTOQUE_BAIXO = 3;

export function diaDe(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function horarioDaDose(dia: string, horario: string): number {
  return new Date(`${dia}T${horario}:00`).getTime();
}

export const doseId = (e: Estado, numero: number) => `${e.dia}:${numero}`;

export const TODOS_OS_DIAS = [0, 1, 2, 3, 4, 5, 6];
const SIGLAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

/** Dia da semana de "AAAA-MM-DD": 0 = domingo ... 6 = sábado. */
export const diaDaSemana = (dia: string) => new Date(`${dia}T12:00:00`).getDay();

/** O remédio desta divisória é tomado neste dia? */
export const tomaNoDia = (d: Divisoria, dia: string) => d.dias.includes(diaDaSemana(dia));

/** "Todos os dias", "Seg a sex", "Fins de semana" ou a lista: "Seg, Qua, Sex". */
export function descreverDias(dias: number[]): string {
  const chave = [...dias].sort().join('');
  if (chave === '0123456') return 'Todos os dias';
  if (chave === '12345') return 'Seg a sex';
  if (chave === '06') return 'Fins de semana';
  return [...dias].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((x) => SIGLAS[x]).join(', '); // semana começando na segunda
}

export function estadoInicial(agora: number): Estado {
  const d = (numero: number, remedio: string, dosagem: string, horario: string, quantidade: number): Divisoria =>
    ({ numero, remedio, dosagem, horario, quantidade, capacidade: 14, dias: [...TODOS_OS_DIAS] });
  const divisorias = [
    d(1, 'Omeprazol', '20 mg', '07:00', 12),
    d(2, 'Losartana', '50 mg', '08:00', 9),
    d(3, 'Vitamina D', '2000 UI', '12:00', 2),
    d(4, 'Metformina', '850 mg', '14:00', 10),
  ];
  return {
    dia: diaDe(agora),
    iniciadoEm: agora,
    divisorias,
    doses: Object.fromEntries(divisorias.map((x) => [x.numero, 'pendente' as StatusDose])),
    pessoas: [
      { id: 'maria', nome: 'Maria', papel: 'Você · proprietária', telefone: '(71) 90000-0000', proprietario: true, ativo: true, privado: false },
      { id: 'carlos', nome: 'Carlos', papel: 'Filho', telefone: '(71) 90000-0001', proprietario: false, ativo: true, privado: false },
      { id: 'ana', nome: 'Ana', papel: 'Filha', telefone: '(71) 90000-0002', proprietario: false, ativo: true, privado: false },
    ],
    regras: {
      lembrete: { proprietario: true, parentes: false }, // "Hora da dose" só existe no modelo da proprietária
      tomada: { proprietario: true, parentes: false },
      perdida: { proprietario: true, parentes: true },
      offline: { proprietario: true, parentes: true },
    },
    historico: [],
    dispositivo: { online: false, rssi: -100, tampaAberta: false },
    saida: [],
    whatsapp: 'desligado',
  };
}

function quemAvisar(e: Estado, evento: EventoAviso | 'todos'): Pessoa[] {
  return e.pessoas.filter((p) => p.ativo && (evento === 'todos'
    || (evento === 'lembrete' && !p.proprietario ? false : e.regras[evento][p.proprietario ? 'proprietario' : 'parentes'])));
}

export function destinatarios(e: Estado, evento: EventoAviso | 'todos'): string[] {
  return quemAvisar(e, evento).map((p) => p.nome);
}

/** Põe o aviso na fila de saída para o WhatsApp. Devolve os nomes de quem deve recebê-lo. */
function enfileirar(e: Estado, tipo: TipoAviso, evento: EventoAviso | 'todos', id: string, em: number, d?: Divisoria): string[] {
  const pessoas = quemAvisar(e, evento);
  const dono = e.pessoas.find((p) => p.proprietario);
  const destinatarios = pessoas.filter((p) => p.telefone.trim()).slice(0, MAX_DESTINATARIOS).map((p) => ({
    nome: p.nome, telefone: p.telefone, proprietario: p.proprietario, privado: !p.proprietario && !!p.privado,
  }));
  if (dono && destinatarios.length) {
    e.saida.push({
      id, tipo, em, paciente: { nome: dono.nome, telefone: dono.telefone }, destinatarios,
      ...(d && { dose: { remedio: d.remedio, dosagem: d.dosagem, divisoria: d.numero, horario: d.horario, quantidade: d.quantidade } }),
    });
    if (e.saida.length > 50) e.saida.splice(0, e.saida.length - 50);
  }
  return pessoas.map((p) => p.nome);
}

/** Registra no histórico e avisa por WhatsApp. */
function registrar(e: Estado, r: Omit<Registro, 'avisados'>, evento: EventoAviso | 'todos', id: string, d?: Divisoria) {
  const avisados = enfileirar(e, r.tipo, evento, id, r.em, d);
  const dose = d && { divisoria: d.numero, remedio: d.remedio, dosagem: d.dosagem, horario: d.horario };
  e.historico.unshift({ ...r, avisados, ...(dose && { dia: e.dia, dose }) });
  e.historico.length = Math.min(e.historico.length, 100);
}

/** Avisos que ainda valem a pena enviar; os vencidos saem da fila. */
export function avisosParaEnviar(e: Estado, agora: number): AvisoMsg[] {
  e.saida = e.saida.filter((a) => agora - a.em <= AVISO_VALIDADE_MS);
  return [...e.saida];
}

export function avisoEntregue(e: Estado, id: string) {
  e.saida = e.saida.filter((a) => a.id !== id);
}

const buscar = (e: Estado, numero: number) => e.divisorias.find((d) => d.numero === numero);

export type Bloqueio = 'offline' | 'fora_do_dia' | 'sem_estoque' | 'ja_processada' | null;

export function bloqueioDeAlerta(e: Estado, numero: number): Bloqueio {
  if (!e.dispositivo.online) return 'offline';
  const d = buscar(e, numero);
  if (d && !tomaNoDia(d, e.dia)) return 'fora_do_dia';
  if (e.doses[numero] !== 'pendente') return 'ja_processada';
  if ((buscar(e, numero)?.quantidade ?? 0) <= 0) return 'sem_estoque';
  return null;
}

/** Doses dentro da janela de horário que a caixa ainda não confirmou. */
export function dosesParaAlertar(e: Estado, agora: number): Divisoria[] {
  return e.divisorias.filter((d) => {
    const inicio = horarioDaDose(e.dia, d.horario);
    return !bloqueioDeAlerta(e, d.numero) && agora >= inicio && agora <= inicio + TOLERANCIA_MIN * 60_000;
  });
}

export const ehAntecipada = (e: Estado, d: Divisoria, agora: number) =>
  agora < horarioDaDose(e.dia, d.horario) - TOLERANCIA_MIN * 60_000;

export function aplicarEvento(e: Estado, ev: EventoMsg, agora: number) {
  const d = buscar(e, ev.divisoria);
  if (!d || ev.doseId !== doseId(e, d.numero)) return; // evento de outro dia ou inválido
  const atual = e.doses[d.numero];
  const nome = `${d.remedio} ${d.dosagem}`;
  const detalhe = `Divisória ${d.numero}`;

  if (atual !== 'pendente' && atual !== 'alertando') return; // mensagem repetida ou atrasada

  if (ev.tipo === 'alertando') {
    // "Hora da dose" sai uma vez só, quando o alarme começa (a caixa repete "alertando" a cada comando).
    if (atual === 'pendente') enfileirar(e, 'lembrete', 'lembrete', `lembrete:${ev.doseId}`, agora, d);
    e.doses[d.numero] = 'alertando';
    return;
  }
  // "aberta": a caixa não enxerga o comprimido, só a tampa. Assumimos que a dose foi retirada.
  e.doses[d.numero] = 'tomada';
  d.quantidade = Math.max(0, d.quantidade - 1);
  registrar(e, { tipo: 'tomada', titulo: `Dose tomada: ${nome}`, detalhe: `${detalhe} · tampa aberta`, em: agora }, 'tomada', `tomada:${ev.doseId}`, d);
  if (d.quantidade === ESTOQUE_BAIXO - 1) {
    registrar(e, { tipo: 'estoque', titulo: `Estoque baixo: ${d.remedio}`, detalhe: `${detalhe} · restam ${d.quantidade} comprimidos`, em: agora }, 'todos', `estoque:${ev.doseId}`, d);
  }
}

/** Marca como perdida a dose não retirada em até 30 minutos. */
export function verificarPerdidas(e: Estado, agora: number) {
  for (const d of e.divisorias) {
    const status = e.doses[d.numero];
    if (status === 'tomada' || status === 'perdida' || !tomaNoDia(d, e.dia)) continue;
    const limite = horarioDaDose(e.dia, d.horario) + TOLERANCIA_MIN * 60_000;
    // Doses que venceram antes de o app começar não são acusadas como perdidas.
    if (agora <= limite || limite < e.iniciadoEm || limite < (d.desde ?? 0)) continue;
    e.doses[d.numero] = 'perdida';
    registrar(e, {
      tipo: 'perdida', titulo: `Dose perdida: ${d.remedio} ${d.dosagem}`,
      detalhe: `Divisória ${d.numero} · horário ${d.horario}`, em: agora,
    }, 'perdida', `perdida:${doseId(e, d.numero)}`, d);
  }
}

export function virarDia(e: Estado, agora: number) {
  if (diaDe(agora) === e.dia) return;
  verificarPerdidas(e, agora);
  e.dia = diaDe(agora);
  for (const d of e.divisorias) e.doses[d.numero] = 'pendente';
}

export function definirOnline(e: Estado, online: boolean, agora: number) {
  if (e.dispositivo.online && !online) {
    // Duas abas abertas registram o mesmo offline com poucos ms de diferença: o id usa o minuto.
    registrar(e, { tipo: 'offline', titulo: 'Dispositivo offline', detalhe: 'Sem conexão com o Wi-Fi', em: agora }, 'offline', `offline:${Math.floor(agora / 60_000)}`);
  }
  e.dispositivo.online = online;
}

export function aplicarStatus(e: Estado, s: StatusMsg) {
  Object.assign(e.dispositivo, s);
}

export type { DadosCadastro } from './contrato';

const minutos = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Devolve o motivo da recusa, ou null se o cadastro pode ser salvo. */
export function erroDeCadastro(e: Estado, c: DadosCadastro): string | null {
  if (!Number.isInteger(c.numero) || c.numero < 1 || c.numero > TOTAL_DIVISORIAS) {
    return `Escolha uma divisória de 1 a ${TOTAL_DIVISORIAS}.`;
  }
  if (!c.remedio.trim()) return 'Informe o nome do remédio.';
  if (!c.dosagem.trim()) return 'Informe a dosagem.';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(c.horario)) return 'Horário inválido (use HH:MM).';
  if (!Number.isInteger(c.capacidade) || c.capacidade < 1) return 'A capacidade deve ser de pelo menos 1 comprimido.';
  if (!Number.isInteger(c.quantidade) || c.quantidade < 0) return 'A quantidade não pode ser negativa.';
  if (!c.dias.length) return 'Escolha pelo menos um dia da semana.';
  if (!c.dias.every((x) => Number.isInteger(x) && x >= 0 && x <= 6) || new Set(c.dias).size !== c.dias.length) return 'Dias da semana inválidos.';
  if (c.quantidade > c.capacidade) return `A divisória comporta no máximo ${c.capacidade} comprimidos.`;
  if (e.doses[c.numero] === 'alertando') return `O alarme da divisória ${c.numero} está tocando. Abra a tampa antes de alterar.`;
  // A caixa só toca um alarme por vez e não sabe qual divisória foi aberta:
  // janelas de horário sobrepostas fariam a dose ser atribuída à divisória errada.
  // Compara na semana inteira: remédios em dias diferentes podem ter o mesmo horário,
  // mas 23:50 de segunda e 00:10 de terça estão a 20 minutos um do outro.
  const naSemana = (dia: number, horario: string) => dia * 1440 + minutos(horario);
  const SEMANA = 7 * 1440;
  const perto = (d: Divisoria) => d.dias.some((a) => c.dias.some((b) => {
    const dif = Math.abs(naSemana(a, d.horario) - naSemana(b, c.horario));
    return Math.min(dif, SEMANA - dif) <= TOLERANCIA_MIN;
  }));
  const conflito = e.divisorias.find((d) => d.numero !== c.numero && perto(d));
  if (conflito) {
    return `Horário muito próximo da dose de ${conflito.remedio} (divisória ${conflito.numero}, ${conflito.horario}, ${descreverDias(conflito.dias).toLowerCase()}). Deixe mais de ${TOLERANCIA_MIN} minutos entre as doses.`;
  }
  return null;
}

/** Cadastra ou substitui o remédio da divisória informada. Devolve o erro, se houver. */
export function cadastrarRemedio(e: Estado, c: DadosCadastro, agora: number): string | null {
  const erro = erroDeCadastro(e, c);
  if (erro) return erro;
  const nova: Divisoria = {
    numero: c.numero, remedio: c.remedio.trim(), dosagem: c.dosagem.trim(),
    horario: c.horario, quantidade: c.quantidade, capacidade: c.capacidade, dias: [...c.dias].sort(),
  };
  const antiga = buscar(e, c.numero);
  if (antiga && antiga.remedio === nova.remedio && antiga.horario === nova.horario) {
    // Reabastecimento ou correção: mantém o status da dose de hoje. Se hoje passou a ser dia
    // do remédio agora, a dose de hoje só conta daqui em diante (como num cadastro novo).
    if (!tomaNoDia(antiga, e.dia) && tomaNoDia(nova, e.dia)) nova.desde = agora;
    Object.assign(antiga, nova);
    return null;
  }
  // Remédio ou horário novo: a dose de hoje recomeça. Se o horário já passou, não é cobrada.
  nova.desde = agora;
  if (antiga) Object.assign(antiga, nova);
  else e.divisorias.push(nova);
  e.divisorias.sort((a, b) => a.numero - b.numero);
  e.doses[c.numero] = 'pendente';
  return null;
}
