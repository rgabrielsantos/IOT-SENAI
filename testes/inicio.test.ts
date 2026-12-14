import { describe, expect, it } from 'vitest';
import { estadoDaCaixa } from '../src/telas';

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
