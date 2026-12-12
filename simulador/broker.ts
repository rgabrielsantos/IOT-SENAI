// Broker MQTT local: TCP 1883 (ESP32 / simulador) e WebSocket 9001 (navegador).
// Sem senha e sem TLS: use somente em rede de testes.
import { createServer as httpServer } from 'node:http';
import { createServer as tcpServer } from 'node:net';
import { Aedes } from 'aedes';
import { createWebSocketStream, WebSocketServer } from 'ws';

const broker = await Aedes.createBroker();
const tcp = Number(process.env.MQTT_PORTA ?? 1883);
const ws = Number(process.env.WS_PORTA ?? 9001);
tcpServer(broker.handle).listen(tcp, () => console.log(`MQTT TCP em :${tcp}`));

const http = httpServer();
new WebSocketServer({ server: http }).on('connection', (ws, req) => broker.handle(createWebSocketStream(ws), req));
http.listen(ws, () => console.log(`MQTT WebSocket em :${ws}`));
