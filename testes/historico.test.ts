import { describe, expect, it } from 'vitest';
import { agruparPorDia, nomeDoDia } from '../src/agenda';
import { paginasPorAltura } from '../src/telas';
import type { Registro } from '../src/tipos';

// 01/12/2026 é uma terça-feira; o fuso dos testes é America/Bahia.
const as = (h: string, dia = '2026-12-01') => new Date(`${dia}T${h}:00`).getTime();
const reg = (titulo: string, em: number): Registro => ({ tipo: 'tomada', titulo, detalhe: '', em, avisados: [] });

describe('nome do dia no histórico', () => {
  it('diz Hoje, Ontem e o dia da semana com a data', () => {
    expect(nomeDoDia('2026-12-01', '2026-12-01')).toBe('Hoje');
    expect(nomeDoDia('2026-11-30', '2026-12-01')).toBe('Ontem');
    expect(nomeDoDia('2026-11-29', '2026-12-01')).toBe('Domingo, 29/11');
    expect(nomeDoDia('2026-11-24', '2026-12-01')).toBe('Terça, 24/11');
  });

  it('vira o mês e o ano sem errar o Ontem', () => {
    expect(nomeDoDia('2026-12-31', '2027-01-01')).toBe('Ontem');
    expect(nomeDoDia('2026-12-30', '2027-01-01')).toBe('Quarta, 30/12/2026');
  });
});

describe('histórico agrupado por dia', () => {
  it('mantém a ordem (mais novo primeiro) e abre um grupo a cada troca de dia', () => {
    const lista = [
      reg('c', as('08:05')),
      reg('b', as('23:50', '2026-11-30')),
      reg('a', as('00:10', '2026-11-30')),
      reg('z', as('16:00', '2026-11-29')),
    ];
    const grupos = agruparPorDia(lista, as('10:00'));
    expect(grupos.map((g) => g.titulo)).toEqual(['Hoje', 'Ontem', 'Domingo, 29/11']);
    expect(grupos.map((g) => g.registros.map((r) => r.titulo))).toEqual([['c'], ['b', 'a'], ['z']]);
  });

  it('usa a hora do registro: 00:10 já é o dia seguinte', () => {
    const grupos = agruparPorDia([reg('madrugada', as('00:10')), reg('noite', as('23:59', '2026-11-30'))], as('09:00'));
    expect(grupos.map((g) => g.titulo)).toEqual(['Hoje', 'Ontem']);
  });

  it('sem registros não cria grupo', () => {
    expect(agruparPorDia([], as('09:00'))).toEqual([]);
  });
});

describe('páginas do histórico pela altura da tela', () => {
  // Cada registro com 80px, título de dia com 30px, 300px de espaço por página.
  const iguais = (n: number) => Array.from({ length: n }, () => 80);

  it('enche cada página até onde cabe, com o título do dia', () => {
    // 30 + 80*3 = 270 cabe; o 4º passaria de 300.
    expect(paginasPorAltura(iguais(7), Array(7).fill('d1'), 30, 300)).toEqual([0, 3, 6]);
  });

  it('troca de dia no meio custa um título a mais', () => {
    // 30+80+80 = 190; dia novo: +30+80 = 300 cabe; o próximo não.
    expect(paginasPorAltura(iguais(4), ['d1', 'd1', 'd2', 'd2'], 30, 300)).toEqual([0, 3]);
  });

  it('registro de duas linhas ocupa mais e empurra o resto', () => {
    // 30+80+120 = 230; o 3º (+80 = 310) já não cabe.
    expect(paginasPorAltura([80, 120, 80, 80], Array(4).fill('d1'), 30, 300)).toEqual([0, 2]);
  });

  it('registro maior que a tela fica sozinho na página, sem laço infinito', () => {
    expect(paginasPorAltura([500, 80], ['d1', 'd1'], 30, 300)).toEqual([0, 1]);
  });

  it('sem registros, uma página vazia', () => {
    expect(paginasPorAltura([], [], 30, 300)).toEqual([0]);
  });
});
