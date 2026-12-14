import { describe, expect, it } from 'vitest';
import { mascararTelefone } from '../src/telas';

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
