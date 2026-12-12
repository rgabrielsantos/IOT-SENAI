import { describe, expect, it } from 'vitest';
import { lerComando, TOTAL_DIVISORIAS } from '../src/contrato';
import {
  aplicarEvento, cadastrarRemedio, doseId, dosesParaAlertar, estadoInicial, verificarPerdidas, virarDia,
  type DadosCadastro,
} from '../src/regras';

const as = (h: string, dia = '2026-12-01') => new Date(`${dia}T${h}:00`).getTime();
const novo = () => {
  const e = estadoInicial(as('06:00'));
  e.dispositivo.online = true;
  return e;
};
/** Caixa com a divisória 4 (Metformina, 14:00) vazia. */
const comVaga = () => {
  const e = novo();
  e.divisorias = e.divisorias.filter((d) => d.numero !== 4);
  delete e.doses[4];
  return e;
};
const dados = (x: Partial<DadosCadastro> = {}): DadosCadastro =>
  ({ numero: 4, remedio: 'Atenolol', dosagem: '25 mg', horario: '16:00', quantidade: 10, capacidade: 14, dias: [0, 1, 2, 3, 4, 5, 6], ...x });

describe('cadastro de remédio na divisória', () => {
  it('o protótipo começa com as 4 divisórias ocupadas', () => {
    expect(novo().divisorias.map((d) => d.numero)).toEqual([1, 2, 3, 4]);
  });

  it('cadastra na divisória livre indicada e mantém a ordem', () => {
    const e = comVaga();
    expect(cadastrarRemedio(e, dados(), as('06:00'))).toBeNull();
    expect(e.divisorias.map((d) => d.numero)).toEqual([1, 2, 3, 4]);
    expect(e.divisorias[3]).toMatchObject({ numero: 4, remedio: 'Atenolol', horario: '16:00', quantidade: 10 });
    expect(e.doses[4]).toBe('pendente');
  });

  it('a dose nova alerta e é confirmada pela divisória dela', () => {
    const e = comVaga();
    cadastrarRemedio(e, dados(), as('06:00'));
    expect(dosesParaAlertar(e, as('16:00')).map((d) => d.numero)).toEqual([4]);
    aplicarEvento(e, { tipo: 'aberta', divisoria: 4, doseId: doseId(e, 4) }, as('16:02'));
    expect(e.doses[4]).toBe('tomada');
    expect(e.divisorias.find((d) => d.numero === 4)!.quantidade).toBe(9);
    expect(e.divisorias.find((d) => d.numero === 3)!.quantidade).toBe(2); // as outras não mudam
  });

  it('cadastra numa divisória do meio e mantém a ordem', () => {
    const e = novo();
    e.divisorias = e.divisorias.filter((d) => d.numero !== 3);
    delete e.doses[3];
    expect(cadastrarRemedio(e, dados({ numero: 3, horario: '11:00' }), as('06:00'))).toBeNull();
    expect(e.divisorias.map((d) => d.numero)).toEqual([1, 2, 3, 4]);
    expect(e.divisorias[2]!.remedio).toBe('Atenolol');
  });

  it('recusa divisória que não existe no protótipo de 4', () => {
    const e = comVaga();
    for (const numero of [0, 5, 6, -1, 2.5, Number.NaN]) {
      expect(cadastrarRemedio(e, dados({ numero }), as('06:00'))).toMatch(/divisória de 1 a 4/);
    }
    expect(e.divisorias).toHaveLength(3);
  });

  it('recusa campos inválidos sem alterar nada', () => {
    const e = comVaga();
    const antes = JSON.stringify(e);
    expect(cadastrarRemedio(e, dados({ remedio: '  ' }), 0)).toMatch(/remédio/);
    expect(cadastrarRemedio(e, dados({ dosagem: '' }), 0)).toMatch(/dosagem/);
    expect(cadastrarRemedio(e, dados({ horario: '24:00' }), 0)).toMatch(/Horário inválido/);
    expect(cadastrarRemedio(e, dados({ horario: '7:00' }), 0)).toMatch(/Horário inválido/);
    expect(cadastrarRemedio(e, dados({ quantidade: -1 }), 0)).toMatch(/negativa/);
    expect(cadastrarRemedio(e, dados({ quantidade: 1.5 }), 0)).toMatch(/negativa/);
    expect(cadastrarRemedio(e, dados({ quantidade: 15 }), 0)).toMatch(/no máximo 14/);
    expect(cadastrarRemedio(e, dados({ capacidade: 0 }), 0)).toMatch(/capacidade/);
    expect(JSON.stringify(e)).toBe(antes);
  });

  it('recusa horário a 30 minutos ou menos de outra divisória (a caixa confundiria as doses)', () => {
    const e = comVaga();
    expect(cadastrarRemedio(e, dados({ horario: '12:30' }), 0)).toMatch(/divisória 3, 12:00/);
    expect(cadastrarRemedio(e, dados({ horario: '11:30' }), 0)).toMatch(/divisória 3/);
    expect(cadastrarRemedio(e, dados({ horario: '06:40' }), 0)).toMatch(/divisória 1/);
    // perto da meia-noite também conta
    cadastrarRemedio(e, dados({ horario: '23:50' }), 0);
    expect(cadastrarRemedio(e, dados({ numero: 1, horario: '00:10', remedio: 'Omeprazol' }), 0)).toMatch(/divisória 4/);
    expect(cadastrarRemedio(e, dados({ numero: 1, horario: '00:21', remedio: 'Omeprazol' }), 0)).toBeNull();
  });

  it('aceita a 31 minutos e ignora o horário antigo da própria divisória', () => {
    const e = novo();
    expect(cadastrarRemedio(e, dados({ horario: '12:31' }), 0)).toBeNull(); // 4 era 14:00, 3 é 12:00
    expect(cadastrarRemedio(e, dados({ numero: 3, horario: '12:20', remedio: 'Vitamina D' }), 0)).toMatch(/divisória 4/);
    expect(cadastrarRemedio(e, dados({ numero: 3, horario: '11:59', remedio: 'Vitamina D' }), 0)).toBeNull();
  });

  it('reabastecer o mesmo remédio não reabre a dose já tomada', () => {
    const e = novo();
    aplicarEvento(e, { tipo: 'aberta', divisoria: 2, doseId: doseId(e, 2) }, as('08:01'));
    const erro = cadastrarRemedio(e, { numero: 2, remedio: 'Losartana', dosagem: '50 mg', horario: '08:00', quantidade: 14, capacidade: 14, dias: [0, 1, 2, 3, 4, 5, 6] }, as('09:00'));
    expect(erro).toBeNull();
    expect(e.doses[2]).toBe('tomada');
    expect(e.divisorias[1]!.quantidade).toBe(14);
    expect(e.divisorias).toHaveLength(4);
  });

  it('trocar o remédio da divisória substitui o anterior e reinicia a dose', () => {
    const e = novo();
    aplicarEvento(e, { tipo: 'aberta', divisoria: 4, doseId: doseId(e, 4) }, as('14:01'));
    expect(cadastrarRemedio(e, dados({ numero: 4, horario: '18:00' }), as('15:00'))).toBeNull();
    expect(e.divisorias).toHaveLength(4);
    expect(e.divisorias[3]).toMatchObject({ numero: 4, remedio: 'Atenolol', horario: '18:00' });
    expect(e.doses[4]).toBe('pendente');
    expect(dosesParaAlertar(e, as('18:00')).map((d) => d.numero)).toEqual([4]);
  });

  it('não acusa como perdida a dose cadastrada depois do horário', () => {
    const e = comVaga();
    cadastrarRemedio(e, dados({ horario: '10:00' }), as('15:00'));
    expect(dosesParaAlertar(e, as('15:00'))).toHaveLength(0);
    verificarPerdidas(e, as('15:01'));
    expect(e.doses[4]).toBe('pendente');
    expect(e.historico.filter((r) => r.detalhe.startsWith('Divisória 4'))).toHaveLength(0);
    // no dia seguinte a dose vale normalmente
    virarDia(e, as('09:00', '2026-12-02'));
    verificarPerdidas(e, as('10:31', '2026-12-02'));
    expect(e.doses[4]).toBe('perdida');
  });

  it('não deixa alterar a divisória com alarme tocando', () => {
    const e = novo();
    aplicarEvento(e, { tipo: 'alertando', divisoria: 1, doseId: doseId(e, 1) }, as('07:00'));
    expect(cadastrarRemedio(e, dados({ numero: 1, horario: '07:00' }), as('07:01'))).toMatch(/alarme/);
    expect(e.divisorias[0]!.remedio).toBe('Omeprazol');
  });
});

describe('contrato com a caixa de 4 divisórias', () => {
  it('o simulador recusa comandos para divisórias que não existem', () => {
    const cmd = (divisoria: number) => JSON.stringify({ tipo: 'alertar', divisoria, doseId: '2026-12-01:1' });
    expect(lerComando(cmd(1))).not.toBeNull();
    expect(lerComando(cmd(4))).not.toBeNull();
    expect(lerComando(cmd(0))).toBeNull();
    expect(lerComando(cmd(5))).toBeNull();
    expect(TOTAL_DIVISORIAS).toBe(4);
  });
});
