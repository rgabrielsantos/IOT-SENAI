// Como o app conversa com a central: recebe o estado ao vivo e manda pedidos.
import mqtt from 'mqtt';
import type { Central } from './central';
import { lerResposta, topicos, type AcaoMsg, type Pedido } from './contrato';
import { lerEstado } from './estado';
import { ehRecusa } from './login';
import type { Login } from './transporte';
import type { Estado } from './tipos';

export interface OuvintesApp {
  estado(e: Estado): void;
  central(online: boolean): void;
  /** O broker recusou o login (senha trocada ou conta removida). */
  recusado?(): void;
}

export interface Conexao {
  conectar(o: OuvintesApp): void;
  /** Pede uma ação à central. Resolve com a mensagem de erro, ou null se deu certo. */
  pedir(p: Pedido): Promise<string | null>;
}

const ESPERA_MS = 6000;
const novoId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Central rodando em outro processo, via MQTT (o navegador usa WebSocket). */
export function conexaoMqtt(url: string, deviceId: string, login: Login = {}): Conexao {
  const t = topicos(deviceId);
  const esperando = new Map<string, (erro: string | null) => void>();
  let cliente: mqtt.MqttClient | null = null;
  return {
    conectar(o) {
      const c = mqtt.connect(url, { ...login, reconnectPeriod: 3000 });
      cliente = c;
      c.on('connect', () => c.subscribe([t.estado, t.central, t.resposta], { qos: 1 }));
      c.on('close', () => o.central(false));
      // Senha errada não melhora tentando de novo: para e avisa a tela.
      c.on('error', (e) => {
        if (!ehRecusa(e)) return;
        c.end(true);
        o.recusado?.();
      });
      c.on('message', (topico, dados) => {
        const texto = dados.toString();
        if (topico === t.central) o.central(texto === '1');
        else if (topico === t.estado) {
          let e: Estado | null = null;
          try { e = lerEstado(JSON.parse(texto)); } catch { /* JSON inválido */ }
          if (e) o.estado(e);
          else console.warn('Estado inválido recebido da central; ignorado.');
        } else if (topico === t.resposta) {
          const r = lerResposta(texto);
          const resolver = r && esperando.get(r.id);
          if (r && resolver) { esperando.delete(r.id); resolver(r.erro); }
        }
      });
    },
    pedir(p) {
      if (!cliente?.connected) return Promise.resolve('Sem conexão com o servidor.');
      const id = novoId();
      return new Promise((resolver) => {
        const tempo = setTimeout(() => {
          esperando.delete(id);
          resolver('A central não respondeu. Ela está rodando (npm run central)?');
        }, ESPERA_MS);
        esperando.set(id, (erro) => { clearTimeout(tempo); resolver(erro); });
        cliente!.publish(t.acao, JSON.stringify({ ...p, id }), { qos: 1 });
      });
    },
  };
}

/**
 * Central dentro do próprio navegador (modo demonstração). O estado é copiado a cada
 * publicação, como se tivesse vindo pela rede, para a tela nunca mexer nele direto.
 */
export function conexaoLocal(criar: (publicar: (e: Estado) => void) => Central): Conexao {
  let ouvintes: OuvintesApp | null = null;
  const central = criar((e) => ouvintes?.estado(lerEstado(JSON.parse(JSON.stringify(e)))!));
  return {
    conectar(o) {
      ouvintes = o;
      o.central(true);
      central.iniciar();
      o.estado(lerEstado(JSON.parse(JSON.stringify(central.estado)))!);
    },
    pedir: async (p) => central.acao({ ...p, id: novoId() } as AcaoMsg),
  };
}
