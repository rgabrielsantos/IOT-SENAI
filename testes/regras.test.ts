import { describe, expect, it } from 'vitest';
import { aplicarEvento, definirOnline, doseId, dosesParaAlertar, estadoInicial, verificarPerdidas } from '../src/regras';

const as = (h: string) => new Date(`2026-12-01T${h}:00`).getTime();
const novo = () => {
  const e = estadoInicial(as('06:00'));
  e.dispositivo.online = true;
  return e;
};

describe('doses', () => {
  it('alerta só dentro da janela e para depois que a caixa confirma', () => {
    const e = novo();
    expect(dosesParaAlertar(e, as('06:59'))).toHaveLength(0);
    expect(dosesParaAlertar(e, as('07:00')).map((d) => d.numero)).toEqual([1]);
    aplicarEvento(e, { tipo: 'alertando', divisoria: 1, doseId: doseId(e, 1) }, as('07:00'));
    expect(dosesParaAlertar(e, as('07:01'))).toHaveLength(0);
  });

  it('tampa aberta marca como tomada e baixa o estoque uma única vez', () => {
    const e = novo();
    const ev = { tipo: 'aberta' as const, divisoria: 1, doseId: doseId(e, 1) };
    aplicarEvento(e, ev, as('07:01'));
    aplicarEvento(e, ev, as('07:02'));
    expect(e.doses[1]).toBe('tomada');
    expect(e.divisorias[0]!.quantidade).toBe(11);
    expect(e.historico[0]!.avisados).toEqual(['Maria']);
  });

  it('vira perdida só depois de 30 minutos e avisa todos', () => {
    const e = novo();
    verificarPerdidas(e, as('07:30'));
    expect(e.doses[1]).toBe('pendente');
    verificarPerdidas(e, as('07:31'));
    verificarPerdidas(e, as('07:45'));
    expect(e.historico).toHaveLength(1);
    expect(e.historico[0]!.avisados).toEqual(['Maria', 'Carlos', 'Ana']);
  });

  it('não alerta com a caixa offline', () => {
    const e = novo();
    definirOnline(e, false, as('07:00'));
    expect(dosesParaAlertar(e, as('07:00'))).toHaveLength(0);
    expect(e.historico[0]!.tipo).toBe('offline');
  });
});
