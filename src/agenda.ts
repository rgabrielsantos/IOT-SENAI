// Agenda da semana para o painel da tela Início: hoje no meio, dias passados vindos do
// histórico e dias seguintes com os remédios cadastrados para aquele dia da semana.
import { diaDe, tomaNoDia } from './regras';
import type { Estado, StatusDose } from './tipos';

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
