// Faz o papel da caixa quando a placa não está por perto.
import mqtt from 'mqtt';
import { loginBroker } from '../servicos/ambiente';
import { lerComando, topicos, type EventoMsg } from '../src/contrato';

const id = process.env.DEVICE_ID ?? 'disp01';
const t = topicos(id);
const cliente = mqtt.connect(process.env.MQTT_URL ?? 'mqtt://localhost:1883', {
  ...loginBroker(),
  will: { topic: t.online, payload: Buffer.from('0'), qos: 1, retain: true },
});

const feitos = new Set<string>();
const status = (tampaAberta: boolean) =>
  cliente.publish(t.status, JSON.stringify({ rssi: -52, tampaAberta }), { retain: true });
const evento = (e: EventoMsg) => cliente.publish(t.evento, JSON.stringify(e), { qos: 1 });

cliente.on('connect', () => {
  console.log(`Dispositivo ${id} conectado`);
  cliente.publish(t.online, '1', { qos: 1, retain: true });
  status(false);
  cliente.subscribe(t.comando, { qos: 1 });
});

cliente.on('message', (_topico, dados) => {
  const c = lerComando(dados.toString());
  if (!c || feitos.has(c.doseId)) return;
  feitos.add(c.doseId);
  console.log(`Alarme: divisória ${c.divisoria}`);
  const base = { divisoria: c.divisoria, doseId: c.doseId };
  evento({ tipo: 'alertando', ...base });
  setTimeout(() => { status(true); evento({ tipo: 'aberta', ...base }); }, 4000); // finge abrir a tampa
  setTimeout(() => status(false), 6000);
});
