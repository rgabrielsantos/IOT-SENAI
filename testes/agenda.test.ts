import { describe, expect, it } from 'vitest';
import { agendaDe, somarDias } from '../src/agenda';
import { lerEstado } from '../src/estado';
import { aplicarEvento, doseId, estadoInicial, virarDia } from '../src/regras';

const as = (h: string, dia = '2026-12-01') => new Date(`${dia}T${h}:00`).getTime();
const novo = () => {
  const e = estadoInicial(as('06:00'));
  e.dispositivo.online = true;
  return e;
};

describe('painel da semana', () => {
  it('mostra 3 dias antes, hoje e 3 depois, atravessando a virada do mês', () => {
    expect(agendaDe(novo()).map((d) => d.dia)).toEqual([
      '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04',
    ]);
    expect(somarDias('2026-12-31', 1)).toBe('2027-01-01');
    expect(somarDias('2024-03-01', -1)).toBe('2024-02-29');
  });

  it('hoje: todos os remédios cadastrados, em ordem de horário, com o status do dia', () => {
    const e = novo();
    e.divisorias[0]!.horario = '21:00'; // Omeprazol vai para o fim
    aplicarEvento(e, { tipo: 'aberta', divisoria: 2, doseId: doseId(e, 2) }, as('08:01'));
    const hoje = agendaDe(e).find((d) => d.hoje)!;
    expect(hoje.doses.map((x) => [x.horario, x.remedio, x.situacao])).toEqual([
      ['08:00', 'Losartana', 'tomada'], ['12:00', 'Vitamina D', 'pendente'], ['14:00', 'Metformina', 'pendente'], ['21:00', 'Omeprazol', 'pendente'],
    ]);
  });

  it('dias seguintes: o que está cadastrado, como "prevista"', () => {
    const futuros = agendaDe(novo()).filter((d) => !d.hoje && !d.passado);
    expect(futuros).toHaveLength(3);
    for (const d of futuros) {
      expect(d.doses.map((x) => x.divisoria)).toEqual([1, 2, 3, 4]);
      expect(d.doses.every((x) => x.situacao === 'prevista')).toBe(true);
    }
  });

  it('dias passados vêm do histórico, inclusive a perdida registrada no dia seguinte', () => {
    const e = novo();
    aplicarEvento(e, { tipo: 'aberta', divisoria: 1, doseId: doseId(e, 1) }, as('07:01'));
    virarDia(e, as('09:00', '2026-12-02')); // as doses 2, 3 e 4 de 01/12 viram perdidas agora
    const ontem = agendaDe(e).find((d) => d.dia === '2026-12-01')!;
    expect(ontem.passado).toBe(true);
    expect(ontem.doses.map((x) => [x.divisoria, x.situacao])).toEqual([[1, 'tomada'], [2, 'perdida'], [3, 'perdida'], [4, 'perdida']]);
    expect(agendaDe(e).find((d) => d.hoje)!.dia).toBe('2026-12-02');
  });

  it('dia passado guarda o remédio da época, mesmo que a divisória mude depois', () => {
    const e = novo();
    aplicarEvento(e, { tipo: 'aberta', divisoria: 4, doseId: doseId(e, 4) }, as('14:01'));
    virarDia(e, as('09:00', '2026-12-02'));
    e.divisorias[3]!.remedio = 'Atenolol';
    const ontem = agendaDe(e).find((d) => d.dia === '2026-12-01')!;
    expect(ontem.doses.find((x) => x.divisoria === 4)!.remedio).toBe('Metformina');
  });

  it('ignora estoque, offline e registros antigos sem dia', () => {
    const e = novo();
    e.historico.push(
      { tipo: 'perdida', titulo: 'antigo', detalhe: 'Divisória 1', em: as('07:31', '2026-11-30'), avisados: [] },
      { tipo: 'offline', titulo: 'x', detalhe: 'y', em: as('10:00', '2026-11-30'), avisados: [] },
      { tipo: 'estoque', titulo: 'x', detalhe: 'y', em: as('10:00', '2026-11-30'), avisados: [], dia: '2026-11-30',
        dose: { divisoria: 3, remedio: 'Vitamina D', dosagem: '2000 UI', horario: '12:00' } },
    );
    expect(agendaDe(e).find((d) => d.dia === '2026-11-30')!.doses).toEqual([]);
  });

  it('registro repetido da mesma divisória conta uma vez (vale o mais novo)', () => {
    const e = novo();
    const dose = { divisoria: 1, remedio: 'Omeprazol', dosagem: '20 mg', horario: '07:00' };
    e.historico.push(
      { tipo: 'tomada', titulo: '', detalhe: '', em: as('07:40', '2026-11-30'), avisados: [], dia: '2026-11-30', dose },
      { tipo: 'perdida', titulo: '', detalhe: '', em: as('07:31', '2026-11-30'), avisados: [], dia: '2026-11-30', dose },
    );
    expect(agendaDe(e).find((d) => d.dia === '2026-11-30')!.doses.map((x) => x.situacao)).toEqual(['tomada']);
  });
});

describe('registro com dia e dose no estado', () => {
  it('passa na validação e recusa dose malformada', () => {
    const e = novo();
    aplicarEvento(e, { tipo: 'aberta', divisoria: 1, doseId: doseId(e, 1) }, as('07:01'));
    const copia = JSON.parse(JSON.stringify(e));
    expect(lerEstado(copia)!.historico[0]).toMatchObject({ dia: '2026-12-01', dose: { divisoria: 1, horario: '07:00' } });
    copia.historico[0].dose.horario = '<b>';
    expect(lerEstado(copia)).toBeNull();
    const semDia = JSON.parse(JSON.stringify(e));
    delete semDia.historico[0].dia;
    expect(lerEstado(semDia)).toBeNull();
  });
});
