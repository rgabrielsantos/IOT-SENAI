import { describe, expect, it } from 'vitest';
import type { DiaAgenda, Situacao } from '../src/agenda';
import { estadoDaCaixa, resumoDoDia } from '../src/telas';

const caixa = (x: Partial<{ online: boolean; rssi: number; tampaAberta: boolean }> = {}) =>
  ({ online: true, rssi: -55, tampaAberta: false, ...x });

describe('estado da caixa no Início', () => {
  it('com tudo certo, só diz que está conectada, sem detalhe', () => {
    expect(estadoDaCaixa(caixa())).toEqual(['ok', 'Caixa conectada', null]);
    expect(estadoDaCaixa(caixa({ rssi: -70 }))[0]).toBe('ok'); // Wi-Fi médio não preocupa ninguém
  });

  it('sem conexão vem antes de tudo e diz o que conferir', () => {
    const [nivel, texto, dica] = estadoDaCaixa(caixa({ online: false, tampaAberta: true, rssi: -90 }));
    expect([nivel, texto]).toEqual(['erro', 'Caixa sem conexão']);
    expect(dica).toMatch(/tomada/);
  });

  it('tampa aberta e Wi-Fi fraco são alertas, nessa ordem', () => {
    expect(estadoDaCaixa(caixa({ tampaAberta: true, rssi: -80 }))[1]).toBe('Tampa aberta');
    expect(estadoDaCaixa(caixa({ rssi: -75 }))[1]).toBe('Wi-Fi fraco');
    expect(estadoDaCaixa(caixa({ rssi: -75 }))[0]).toBe('alerta');
  });
});

const dia = (tipo: 'passado' | 'hoje' | 'futuro', ...situacoes: Situacao[]): DiaAgenda => ({
  dia: '2026-12-01', hoje: tipo === 'hoje', passado: tipo === 'passado',
  doses: situacoes.map((situacao, i) => ({ horario: `0${7 + i}:00`, remedio: 'R', dosagem: '1 mg', divisoria: i + 1, situacao })),
});

describe('resumo do dia no painel da semana', () => {
  it('hoje: quantas tomou e quantas faltam', () => {
    expect(resumoDoDia(dia('hoje', 'tomada', 'tomada', 'tomada', 'pendente'))).toBe('3 de 4 tomadas · falta 1');
    expect(resumoDoDia(dia('hoje', 'tomada', 'alertando', 'pendente'))).toBe('1 de 3 tomadas · faltam 2');
    expect(resumoDoDia(dia('hoje', 'tomada', 'tomada'))).toBe('Todas as 2 doses tomadas ✓');
    expect(resumoDoDia(dia('hoje', 'tomada'))).toBe('Dose tomada ✓');
  });

  it('dia que passou: mostra as perdidas', () => {
    expect(resumoDoDia(dia('passado', 'tomada', 'perdida', 'tomada'))).toBe('2 de 3 tomadas · 1 perdida');
    expect(resumoDoDia(dia('passado', 'perdida', 'perdida'))).toBe('0 de 2 tomadas · 2 perdidas');
  });

  it('dia que vem: quantos remédios e o primeiro horário', () => {
    expect(resumoDoDia(dia('futuro', 'prevista', 'prevista', 'prevista'))).toBe('3 remédios, o primeiro às 07:00');
    expect(resumoDoDia(dia('futuro', 'prevista'))).toBe('1 remédio, o primeiro às 07:00');
  });

  it('sem doses não repete o que a lista já diz', () => {
    expect(resumoDoDia(dia('hoje'))).toBe('');
  });
});
