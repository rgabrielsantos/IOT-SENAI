import { describe, expect, it } from 'vitest';
import { estadoInicial } from '../src/regras';
import { confirmacao, mascararTelefone } from '../src/telas';

describe('telefone mascarado na tela Avisos', () => {
  it('mostra o DDD e os 4 últimos dígitos, em qualquer formato digitado', () => {
    expect(mascararTelefone('(71) 99999-0001')).toBe('(71) ••••-0001');
    expect(mascararTelefone('71999990001')).toBe('(71) ••••-0001');
    expect(mascararTelefone('+55 71 99999-0001')).toBe('(71) ••••-0001');
    expect(mascararTelefone('(71) 3333-0002')).toBe('(71) ••••-0002'); // fixo, 8 dígitos
  });

  it('sem DDD, só o final; curto demais, como está', () => {
    expect(mascararTelefone('99999-0001')).toBe('••••-0001');
    expect(mascararTelefone('1234')).toBe('1234');
  });
});

describe('confirmação depois que a central aceita', () => {
  const e = estadoInicial(new Date('2026-12-01T09:00:00').getTime()); // Maria (dona), Carlos e Ana
  const carlos = e.pessoas.find((p) => p.nome === 'Carlos')!.id;

  it('diz o efeito, com o nome da pessoa', () => {
    expect(confirmacao({ tipo: 'ativar_pessoa', pessoa: carlos, valor: false }, e)).toBe('Carlos não recebe mais avisos');
    expect(confirmacao({ tipo: 'ativar_pessoa', pessoa: carlos, valor: true }, e)).toBe('Carlos volta a receber os avisos');
    expect(confirmacao({ tipo: 'privacidade', pessoa: carlos, valor: true }, e)).toBe('Carlos vai receber sem o nome do remédio');
    expect(confirmacao({ tipo: 'adicionar_pessoa', nome: 'Bia', papel: 'Neta', telefone: '71999990003', privado: false }, e)).toBe('Bia vai receber os avisos');
  });

  it('regras dizem qual aviso e para quem', () => {
    expect(confirmacao({ tipo: 'regra', evento: 'perdida', quem: 'parentes', valor: false }, e)).toBe('"Dose perdida" desligado para os acompanhantes');
    expect(confirmacao({ tipo: 'regra', evento: 'offline', quem: 'proprietario', valor: true }, e)).toBe('"Caixa sem conexão" ligado para Maria');
  });

  it('cadastro e alarme', () => {
    const dados = { numero: 2, remedio: 'Losartana', dosagem: '50 mg', horario: '08:00', quantidade: 10, capacidade: 14, dias: [1] };
    expect(confirmacao({ tipo: 'cadastrar', dados }, e)).toBe('Divisória 2 salva: Losartana');
    expect(confirmacao({ tipo: 'lembrar', divisoria: 2 }, e)).toBe('Pronto: a caixa vai tocar agora');
  });
});
