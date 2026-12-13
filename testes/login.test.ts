import { createServer, type Server } from 'node:net';
import { Aedes } from 'aedes';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ehRecusa, testarLogin } from '../src/login';

// Broker de verdade (aedes) que só aceita maria / senha-certa, como o Mosquitto do servidor.
let broker: Aedes;
let servidor: Server;
let url = '';

beforeAll(async () => {
  broker = await Aedes.createBroker({
    authenticate: (_cliente, usuario, senha, pronto) => {
      if (usuario === 'maria' && senha?.toString() === 'senha-certa') return pronto(null, true);
      const erro = Object.assign(new Error('recusado'), { returnCode: 4 }); // usuário ou senha errados
      pronto(erro as never, false);
    },
  });
  servidor = createServer(broker.handle);
  await new Promise<void>((ok) => servidor.listen(0, '127.0.0.1', ok));
  const endereco = servidor.address();
  url = `mqtt://127.0.0.1:${typeof endereco === 'object' && endereco ? endereco.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((ok) => servidor.close(() => ok()));
  await new Promise<void>((ok) => broker.close(() => ok()));
});

describe('login no broker', () => {
  it('entra com usuário e senha certos', async () => {
    expect(await testarLogin(url, { usuario: 'maria', senha: 'senha-certa' })).toBeNull();
  });

  it('recusa senha errada com mensagem clara', async () => {
    expect(await testarLogin(url, { usuario: 'maria', senha: 'errada' })).toBe('Usuário ou senha incorretos.');
  });

  it('recusa usuário que não existe', async () => {
    expect(await testarLogin(url, { usuario: 'joao', senha: 'senha-certa' })).toBe('Usuário ou senha incorretos.');
  });

  it('servidor fora do ar não é confundido com senha errada', async () => {
    const fora = await testarLogin('mqtt://127.0.0.1:1', { usuario: 'maria', senha: 'senha-certa' }, 2000);
    expect(fora).toMatch(/servidor/);
  });

  it('reconhece os códigos de recusa do MQTT 3.1.1 e do MQTT 5', () => {
    for (const code of [4, 5, 134, 135]) expect(ehRecusa({ code })).toBe(true);
    expect(ehRecusa({ code: 'ECONNREFUSED' })).toBe(false);
    expect(ehRecusa(null)).toBe(false);
  });
});
