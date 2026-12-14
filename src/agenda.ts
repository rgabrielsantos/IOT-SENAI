// Agenda da semana para o painel da tela Início: hoje no meio, dias passados vindos do
// histórico e dias seguintes com os remédios cadastrados para aquele dia da semana.
import { diaDaSemana, diaDe, tomaNoDia } from './regras';
import type { Divisoria, Estado, Registro, StatusDose } from './tipos';

export type Situacao = StatusDose | 'prevista';

export interface DoseAgenda {
  horario: string;
  remedio: string;
  dosagem: string;
  divisoria: number;
  situacao: Situacao;
}

export interface DiaAgenda {
  dia: string; // "AAAA-MM-DD"
  hoje: boolean;
  passado: boolean;
  doses: DoseAgenda[]; // em ordem de horário; cada dose é 1 comprimido
}

export function somarDias(dia: string, n: number): string {
  const d = new Date(`${dia}T12:00:00`); // meio-dia evita erro na troca de horário de verão
  d.setDate(d.getDate() + n);
  return diaDe(d.getTime());
}

const porHorario = (a: DoseAgenda, b: DoseAgenda) => a.horario.localeCompare(b.horario) || a.divisoria - b.divisoria;

function passado(e: Estado, dia: string): DoseAgenda[] {
  const vistas = new Set<number>();
  const doses: DoseAgenda[] = [];
  for (const r of e.historico) { // do mais novo para o mais velho: vale o último registro de cada divisória
    if (r.dia !== dia || !r.dose || (r.tipo !== 'tomada' && r.tipo !== 'perdida') || vistas.has(r.dose.divisoria)) continue;
    vistas.add(r.dose.divisoria);
    doses.push({ ...r.dose, situacao: r.tipo });
  }
  return doses.sort(porHorario);
}

export function agendaDe(e: Estado, antes = 3, depois = 3): DiaAgenda[] {
  // Hoje mostra também o que já aconteceu, mesmo que o dia tenha saído da agenda depois.
  const aconteceu = (n: number, dia: string) => dia === e.dia && (e.doses[n] ?? 'pendente') !== 'pendente';
  const cadastradas = (dia: string, situacao: (n: number) => Situacao) => e.divisorias
    .filter((d) => tomaNoDia(d, dia) || aconteceu(d.numero, dia))
    .map((d) => ({ horario: d.horario, remedio: d.remedio, dosagem: d.dosagem, divisoria: d.numero, situacao: situacao(d.numero) }))
    .sort(porHorario);
  const dias: DiaAgenda[] = [];
  for (let i = -antes; i <= depois; i++) {
    const dia = somarDias(e.dia, i);
    const doses = i < 0 ? passado(e, dia) : cadastradas(dia, (n) => (i === 0 ? e.doses[n] ?? 'pendente' : 'prevista'));
    dias.push({ dia, hoje: i === 0, passado: i < 0, doses });
  }
  return dias;
}

const DIAS_POR_EXTENSO = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

/** "Hoje", "Ontem" ou "Domingo, 29/11" (com o ano só quando não é o ano de hoje). */
export function nomeDoDia(dia: string, hoje: string): string {
  if (dia === hoje) return 'Hoje';
  if (dia === somarDias(hoje, -1)) return 'Ontem';
  const [ano, mes, d] = dia.split('-');
  return `${DIAS_POR_EXTENSO[diaDaSemana(dia)]}, ${d}/${mes}${ano === hoje.slice(0, 4) ? '' : `/${ano}`}`;
}

export interface GrupoDoDia {
  titulo: string;
  registros: Registro[];
}

/**
 * Separa o histórico por dia do relógio do celular, na ordem em que chega (o mais novo
 * primeiro). Usa a hora do registro, e não o dia da dose, porque é o que a pessoa
 * lembra: "ontem à noite a caixa ficou sem internet".
 */
export function agruparPorDia(registros: Registro[], agora: number): GrupoDoDia[] {
  const hoje = diaDe(agora);
  const grupos: GrupoDoDia[] = [];
  let atual: GrupoDoDia | null = null;
  let diaAtual = '';
  for (const r of registros) {
    const dia = diaDe(r.em);
    if (!atual || dia !== diaAtual) {
      atual = { titulo: nomeDoDia(dia, hoje), registros: [] };
      grupos.push(atual);
      diaAtual = dia;
    }
    atual.registros.push(r);
  }
  return grupos;
}

/**
 * Último dia em que ainda há comprimido para esta divisória ("AAAA-MM-DD"), contando 1 por dia
 * de tomar. A dose de hoje só conta se ainda vai ser tomada: tomada já saiu da caixa, e perdida
 * deixou o comprimido lá dentro. null quando está vazia ou não tem dia marcado.
 */
export function ultimoDiaDoEstoque(e: Estado, d: Divisoria): string | null {
  if (d.quantidade <= 0 || !d.dias.length) return null;
  const hojeJaPassou = ['tomada', 'perdida'].includes(e.doses[d.numero] ?? 'pendente');
  let resta = d.quantidade;
  let dia = e.dia;
  for (let i = 0; i < 2000; i++, dia = somarDias(dia, 1)) { // 2000 dias: trava contra laço infinito
    if (!tomaNoDia(d, dia) || (i === 0 && hojeJaPassou)) continue;
    if (--resta === 0) return dia;
  }
  return null;
}

/** "Acaba hoje", "Acaba amanhã" ou "Dá até sáb., 05/12": quando comprar mais. */
export function duracaoDoEstoque(e: Estado, d: Divisoria): string {
  const ultimo = ultimoDiaDoEstoque(e, d);
  if (!ultimo) return d.quantidade <= 0 ? 'Vazia: coloque mais comprimidos' : 'Sem dia marcado';
  if (ultimo === e.dia) return 'Acaba hoje';
  if (ultimo === somarDias(e.dia, 1)) return 'Acaba amanhã';
  const [, mes, dd] = ultimo.split('-');
  const sem = new Date(`${ultimo}T12:00:00`).toLocaleDateString('pt-BR', { weekday: 'short' });
  return `Dá até ${sem} ${dd}/${mes}`;
}
