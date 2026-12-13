// Lado da caixa e do serviço de WhatsApp, visto pela central.
// Duas implementações: MQTT real (central em Node) e simulação dentro do navegador (modo demonstração).
import mqtt from 'mqtt';
import {
  lerEvento, lerStatus, lerStatusWhatsApp, topicos,
  type AvisoMsg, type ComandoMsg, type EventoMsg, type StatusMsg, type StatusWhatsApp,
} from './contrato';

export interface Ouvintes {
  online(v: boolean): void;
  status(s: StatusMsg): void;
  evento(e: EventoMsg): void;
  whatsapp(s: StatusWhatsApp): void;
  semConexao?(): void; // a conexão com o broker caiu
}

export interface Transporte {
  conectar(o: Ouvintes): void;
  enviar(c: ComandoMsg): void;
  /** Entrega o aviso ao serviço de WhatsApp. Devolve false se não deu para enviar agora. */
  avisar(a: AvisoMsg): boolean;
}

/** Usuário e senha do broker. Vazio = broker sem login (o local, do npm run broker). */
export interface Login {
  username?: string;
  password?: string;
}

export function transporteMqtt(url: string, deviceId: string, login: Login = {}): Transporte {
  const t = topicos(deviceId);
  let cliente: mqtt.MqttClient;
  return {
    conectar(o) {
      cliente = mqtt.connect(url, { ...login, reconnectPeriod: 3000 });
      cliente.on('connect', () => cliente.subscribe([t.online, t.status, t.evento, t.whatsapp], { qos: 1 }));
      cliente.on('close', () => o.semConexao?.());
      cliente.on('message', (topico, dados) => {
        const texto = dados.toString();
        if (topico === t.online) o.online(texto === '1');
        else if (topico === t.status) { const s = lerStatus(texto); if (s) o.status(s); }
        else if (topico === t.evento) { const e = lerEvento(texto); if (e) o.evento(e); }
        else if (topico === t.whatsapp) o.whatsapp(lerStatusWhatsApp(texto));
      });
    },
    // Nunca enfileirar comando offline: ele poderia tocar o alarme horas depois.
    enviar(c) {
      if (cliente.connected) cliente.publish(t.comando, JSON.stringify(c), { qos: 1 });
    },
    // Sem conexão, o aviso fica na fila da central e sai na próxima tentativa.
    avisar(a) {
      if (!cliente?.connected) return false;
      cliente.publish(t.aviso, JSON.stringify(a), { qos: 1 });
      return true;
    },
  };
}

export interface Simulado extends Transporte {
  abrirTampa(): void;
  alternarWifi(): void;
}

export function transporteSimulado(): Simulado {
  let o: Ouvintes;
  let ligado = true;
  let alarme: ComandoMsg | null = null;
  const feitos = new Set<string>();
  const status = (tampaAberta: boolean) => o.status({ rssi: -52, tampaAberta });
  return {
    conectar(ouvintes) { o = ouvintes; o.online(true); status(false); },
    avisar: () => false, // modo demonstração: nada sai do navegador
    enviar(c) {
      if (!ligado || feitos.has(c.doseId)) return;
      alarme = c;
      setTimeout(() => o.evento({ tipo: 'alertando', divisoria: c.divisoria, doseId: c.doseId }), 300);
    },
    abrirTampa() {
      if (!ligado) return;
      status(true);
      if (alarme) {
        feitos.add(alarme.doseId);
        o.evento({ tipo: 'aberta', divisoria: alarme.divisoria, doseId: alarme.doseId });
        alarme = null;
      }
      setTimeout(() => status(false), 1500);
    },
    alternarWifi() {
      ligado = !ligado;
      o.online(ligado);
    },
  };
}
