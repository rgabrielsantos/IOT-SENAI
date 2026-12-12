import { describe, expect, it } from 'vitest';
import { agendaDe } from '../src/agenda';
import { criarCentral } from '../src/central';
import { lerAcao, type DadosCadastro } from '../src/contrato';
import { lerEstado, restaurarEstado } from '../src/estado';
import {
  bloqueioDeAlerta, cadastrarRemedio, descreverDias, diaDaSemana, dosesParaAlertar, estadoInicial, tomaNoDia,
  verificarPerdidas, virarDia,
} from '../src/regras';

// 01/12/2026 é uma terça-feira (2).
const as = (h: string, dia = '2026-12-01') => new Date(`${dia}T${h}:00`).getTime();
const novo = (inicio = '06:00') => {
  const e = estadoInicial(as(inicio));
  e.dispositivo.online = true;
  return e;
};
const SEG_QUA_SEX = [1, 3, 5];
const dados = (x: Partial<DadosCadastro> = {}): DadosCadastro =>
  ({ numero: 4, remedio: 'Atenolol', dosagem: '25 mg', horario: '16:00', quantidade: 10, capacidade: 14, dias: SEG_QUA_SEX, ...x });

describe('dias da semana', () => {
  it('calcula o dia da semana e descreve a agenda', () => {
    expect(diaDaSemana('2026-12-01')).toBe(2);
    expect(diaDaSemana('2026-12-06')).toBe(0);
    expect(descreverDias([0, 1, 2, 3, 4, 5, 6])).toBe('Todos os dias');
    expect(descreverDias([5, 4, 3, 2, 1])).toBe('Seg a sex');
    expect(descreverDias([6, 0])).toBe('Fins de semana');
    expect(descreverDias([0, 5, 1, 3])).toBe('Seg, Qua, Sex, Dom');
  });

  it('remédio fora do dia não toca, não vira perdida e não pode ser lembrado', () => {
    const e = novo();
    expect(cadastrarRemedio(e, dados({ horario: '16:00' }), as('06:00'))).toBeNull(); // seg/qua/sex; hoje é terça
    expect(tomaNoDia(e.divisorias[3]!, e.dia)).toBe(false);
    expect(dosesParaAlertar(e, as('16:00')).map((d) => d.numero)).not.toContain(4);
    expect(bloqueioDeAlerta(e, 4)).toBe('fora_do_dia');
    verificarPerdidas(e, as('23:00'));
    expect(e.doses[4]).toBe('pendente');
    expect(e.historico.filter((r) => r.dose?.divisoria === 4)).toHaveLength(0);
  });

  it('no dia certo o mesmo remédio toca e, sem tampa, vira perdida', () => {
    const e = novo();
    cadastrarRemedio(e, dados(), as('06:00'));
    virarDia(e, as('06:00', '2026-12-02')); // quarta
    expect(dosesParaAlertar(e, as('16:00', '2026-12-02')).map((d) => d.numero)).toEqual([4]);
    verificarPerdidas(e, as('16:31', '2026-12-02'));
    expect(e.doses[4]).toBe('perdida');
  });

  it('mesmo horário em dias diferentes não é conflito', () => {
    const e2 = novo();
    e2.divisorias[2]!.dias = [2, 4]; // Vitamina D 12:00 só ter/qui
    expect(cadastrarRemedio(e2, dados({ horario: '12:10', dias: [1, 3, 5] }), 0)).toBeNull();
    expect(cadastrarRemedio(e2, dados({ horario: '12:10', dias: [1, 4] }), 0)).toMatch(/Vitamina D \(divisória 3, 12:00, ter, qui\)/);
  });

  it('conflito atravessando a meia-noite entre dias da semana', () => {
    const e = novo();
    e.divisorias = e.divisorias.filter((d) => d.numero === 1); // só Omeprazol 07:00 todos os dias
    e.doses = { 1: 'pendente' };
    expect(cadastrarRemedio(e, dados({ numero: 2, horario: '23:50', dias: [6] }), 0)).toBeNull(); // sábado 23:50
    expect(cadastrarRemedio(e, dados({ numero: 3, horario: '00:10', dias: [0] }), 0)).toMatch(/divisória 2/); // domingo 00:10: 20 min
    expect(cadastrarRemedio(e, dados({ numero: 3, horario: '00:10', dias: [1] }), 0)).toBeNull(); // segunda 00:10: longe
  });

  it('recusa agenda vazia ou inválida', () => {
    const e = novo();
    expect(cadastrarRemedio(e, dados({ dias: [] }), 0)).toBe('Escolha pelo menos um dia da semana.');
    expect(cadastrarRemedio(e, dados({ dias: [7] }), 0)).toBe('Dias da semana inválidos.');
    expect(cadastrarRemedio(e, dados({ dias: [1, 1] }), 0)).toBe('Dias da semana inválidos.');
    expect(cadastrarRemedio(e, dados({ dias: [1.5] }), 0)).toBe('Dias da semana inválidos.');
  });

  it('incluir hoje depois do horário não acusa a dose de hoje como perdida', () => {
    const e = novo();
    e.divisorias[0]!.dias = [1, 3]; // Omeprazol 07:00, seg/qua (hoje é terça)
    const omeprazol = { numero: 1, remedio: 'Omeprazol', dosagem: '20 mg', horario: '07:00', quantidade: 12, capacidade: 14 };
    expect(cadastrarRemedio(e, { ...omeprazol, dias: [1, 2, 3] }, as('15:00'))).toBeNull(); // passa a incluir terça às 15:00
    verificarPerdidas(e, as('15:01')); // as doses das 08:00, 12:00 e 14:00 de hoje viram perdidas
    expect(e.doses[1]).toBe('pendente');
    expect(e.historico.filter((r) => r.dose?.divisoria === 1)).toHaveLength(0);
    virarDia(e, as('06:00', '2026-12-02')); // quarta: vale normalmente
    verificarPerdidas(e, as('07:31', '2026-12-02'));
    expect(e.doses[1]).toBe('perdida');
  });

  it('mudar só os dias mantém a dose de hoje já tomada', () => {
    const e = novo();
    e.doses[1] = 'tomada';
    const omeprazol = { numero: 1, remedio: 'Omeprazol', dosagem: '20 mg', horario: '07:00', quantidade: 12, capacidade: 14 };
    expect(cadastrarRemedio(e, { ...omeprazol, dias: [2, 4] }, as('09:00'))).toBeNull();
    expect(e.doses[1]).toBe('tomada');
    expect(e.divisorias[0]!.dias).toEqual([2, 4]);
  });

  it('painel: dose já tomada hoje continua no dia mesmo se hoje sair da agenda', () => {
    const e = novo();
    e.doses[2] = 'tomada';
    const losartana = { numero: 2, remedio: 'Losartana', dosagem: '50 mg', horario: '08:00', quantidade: 9, capacidade: 14 };
    expect(cadastrarRemedio(e, { ...losartana, dias: [1, 3] }, as('09:00'))).toBeNull(); // tira a terça
    const dias = agendaDe(e);
    expect(dias.find((d) => d.hoje)!.doses.find((x) => x.divisoria === 2)?.situacao).toBe('tomada');
    expect(dias.find((d) => d.dia === '2026-12-03')!.doses.some((x) => x.divisoria === 2)).toBe(false); // quinta: não
  });

  it('painel: cada dia mostra só os remédios daquele dia', () => {
    const e = novo();
    cadastrarRemedio(e, dados({ horario: '16:00' }), as('06:00')); // Atenolol seg/qua/sex na divisória 4
    const contagem = Object.fromEntries(agendaDe(e).filter((d) => !d.passado).map((d) => [d.dia, d.doses.map((x) => x.remedio).join(',')]));
    expect(contagem).toEqual({
      '2026-12-01': 'Omeprazol,Losartana,Vitamina D', // terça
      '2026-12-02': 'Omeprazol,Losartana,Vitamina D,Atenolol', // quarta
      '2026-12-03': 'Omeprazol,Losartana,Vitamina D', // quinta
      '2026-12-04': 'Omeprazol,Losartana,Vitamina D,Atenolol', // sexta
    });
  });
});

describe('dias no estado e nos pedidos', () => {
  it('estado sem dias é inválido para a tela; estado salvo antigo vira "todos os dias"', () => {
    const e = JSON.parse(JSON.stringify(novo()));
    delete e.divisorias[0].dias;
    expect(lerEstado(e)).toBeNull();
    const r = restaurarEstado(e, as('09:00'))!;
    expect(r.divisorias[0]!.dias).toEqual([0, 1, 2, 3, 4, 5, 6]);
    e.divisorias[1].dias = [];
    expect(restaurarEstado(e, as('09:00'))).toBeNull();
  });

  it('pedido de cadastro leva os dias; dias malformados são recusados', () => {
    const p = { id: 'a', tipo: 'cadastrar', dados: dados() };
    expect(lerAcao(JSON.stringify(p))).toEqual(p);
    expect(lerAcao(JSON.stringify({ ...p, dados: { ...dados(), dias: 'seg' } }))).toBeNull();
    expect(lerAcao(JSON.stringify({ ...p, dados: { ...dados(), dias: ['1'] } }))).toBeNull();
  });

  it('central recusa "lembrar agora" fora do dia', () => {
    const e = novo();
    e.divisorias[1]!.dias = [1]; // Losartana só às segundas
    const comandos: unknown[] = [];
    const c = criarCentral({
      estado: e, agora: () => as('09:00'), publicar: () => {},
      dispositivo: { conectar: (o) => o.online(true), enviar: (x) => comandos.push(x), avisar: () => true },
    });
    c.iniciar();
    expect(c.acao({ id: 'x', tipo: 'lembrar', divisoria: 2 })).toBe('Esse remédio não é tomado hoje.');
    expect(comandos).toHaveLength(0);
  });
});
