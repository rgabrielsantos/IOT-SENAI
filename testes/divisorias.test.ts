import { describe, expect, it } from 'vitest';
import { duracaoDoEstoque, ultimoDiaDoEstoque } from '../src/agenda';
import { estadoInicial } from '../src/regras';
import type { Divisoria, StatusDose } from '../src/tipos';

// 01/12/2026 é uma terça-feira. Uma divisória só, por padrão todo dia e com 5 comprimidos.
const montar = (x: Partial<Divisoria>, hoje?: StatusDose) => {
  const e = estadoInicial(new Date('2026-12-01T06:00:00').getTime());
  const d = { ...e.divisorias[0]!, quantidade: 5, dias: [0, 1, 2, 3, 4, 5, 6], ...x };
  e.divisorias = [d];
  e.doses = hoje ? { [d.numero]: hoje } : {};
  return { e, d };
};
const ultimo = (x: Partial<Divisoria>, hoje?: StatusDose) => { const { e, d } = montar(x, hoje); return ultimoDiaDoEstoque(e, d); };
const texto = (x: Partial<Divisoria>, hoje?: StatusDose) => { const { e, d } = montar(x, hoje); return duracaoDoEstoque(e, d); };

describe('até quando dura o estoque da divisória', () => {
  it('todo dia, dose de hoje ainda por tomar: 5 comprimidos vão de terça a sábado', () => {
    expect(ultimo({}, 'pendente')).toBe('2026-12-05');
    expect(texto({}, 'pendente')).toBe('Dá até sáb. 05/12');
  });

  it('dose de hoje já tomada (ou perdida) não conta mais hoje', () => {
    expect(ultimo({}, 'tomada')).toBe('2026-12-06');
    expect(ultimo({}, 'perdida')).toBe('2026-12-06');
  });

  it('só seg, qua e sex: 3 comprimidos duram até a outra segunda', () => {
    expect(ultimo({ quantidade: 3, dias: [1, 3, 5] })).toBe('2026-12-07'); // qua 2, sex 4, seg 7
  });

  it('fala "hoje" e "amanhã" quando está no fim', () => {
    expect(texto({ quantidade: 1 }, 'pendente')).toBe('Acaba hoje');
    expect(texto({ quantidade: 1 }, 'tomada')).toBe('Acaba amanhã');
  });

  it('vazia ou sem dia marcado', () => {
    expect(texto({ quantidade: 0 })).toBe('Vazia: coloque mais comprimidos');
    expect(texto({ dias: [] })).toBe('Sem dia marcado');
  });
});
