// Central do dispenser: guarda o estado, aplica as regras e avisa todas as telas em tempo real.
// Funciona com o app fechado: alarmes, doses perdidas e WhatsApp não dependem do navegador.
//   npm run central
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import mqtt from 'mqtt';
import { loginBroker } from './ambiente';
import { criarCentral } from '../src/central';
import { idDoPedido, lerAcao, topicos } from '../src/contrato';
import { restaurarEstado } from '../src/estado';
import { estadoInicial } from '../src/regras';
import { transporteMqtt } from '../src/transporte';
import type { Estado } from '../src/tipos';

const id = process.env.DEVICE_ID ?? 'disp01';
const url = process.env.MQTT_URL ?? 'mqtt://localhost:1883';
const pasta = process.env.DADOS_DIR ?? 'dados';
const arquivo = join(pasta, `estado-${id}.json`);
const t = topicos(id);

function carregar(): Estado {
  let texto: string;
  try {
    texto = readFileSync(arquivo, 'utf8');
  } catch {
    console.log(`[estado] ${arquivo} não existe: começando com os remédios de exemplo`);
    return estadoInicial(Date.now());
  }
  let e: Estado | null = null;
  try { e = restaurarEstado(JSON.parse(texto), Date.now()); } catch { /* JSON inválido */ }
  if (e) {
    console.log(`[estado] carregado de ${arquivo}`);
    return e;
  }
  // Não sobrescreve um arquivo que não deu para ler: guarda uma cópia para conferir depois.
  const copia = `${arquivo}.invalido-${Date.now()}`;
  renameSync(arquivo, copia);
  console.error(`[ERRO] ${arquivo} inválido; copiado para ${copia}. Começando com os remédios de exemplo.`);
  return estadoInicial(Date.now());
}

function salvar(e: Estado) {
  mkdirSync(pasta, { recursive: true });
  const temporario = `${arquivo}.tmp`;
  writeFileSync(temporario, JSON.stringify(e, null, 2));
  renameSync(temporario, arquivo); // troca atômica: uma queda no meio não corrompe o arquivo
}

const app = mqtt.connect(url, {
  ...loginBroker(),
  reconnectPeriod: 3000,
  will: { topic: t.central, payload: Buffer.from('0'), qos: 1, retain: true },
});
const publicarEstado = (e: Estado) => {
  if (app.connected) app.publish(t.estado, JSON.stringify(e), { qos: 1, retain: true });
};

const central = criarCentral({
  estado: carregar(),
  dispositivo: transporteMqtt(url, id, loginBroker()),
  agora: Date.now,
  publicar(e) {
    salvar(e);
    publicarEstado(e);
  },
});

app.on('connect', () => {
  console.log(`[OK] MQTT conectado em ${url}; caixa ${id}`);
  app.publish(t.central, '1', { qos: 1, retain: true });
  app.subscribe(t.acao, { qos: 1 });
  publicarEstado(central.estado); // quem abrir o app agora recebe o estado atual
});
app.on('error', (erro) => console.error(`[ERRO] MQTT: ${erro.message}`));
app.on('message', (_topico, dados) => {
  const texto = dados.toString();
  const acao = lerAcao(texto);
  const erro = acao ? central.acao(acao) : 'Pedido inválido.';
  const pedido = acao?.id ?? idDoPedido(texto);
  console.log(`[ação] ${acao?.tipo ?? 'inválida'}${erro ? ` → recusada: ${erro}` : ' → ok'}`);
  if (pedido) app.publish(t.resposta, JSON.stringify({ id: pedido, erro }), { qos: 1 });
});

central.iniciar();
setInterval(() => central.tique(), Number(process.env.TIQUE_MS ?? 15_000));

// O estado é salvo primeiro; o MQTT não pode segurar a saída se o broker estiver fora do ar.
let saindo = false;
async function sair() {
  if (saindo) process.exit(1);
  saindo = true;
  console.log('\nEncerrando... (Ctrl+C de novo para forçar)');
  setTimeout(() => process.exit(1), 5000).unref();
  salvar(central.estado);
  if (app.connected) await app.publishAsync(t.central, '0', { qos: 1, retain: true }).catch(() => {});
  await app.endAsync(true).catch(() => {});
  process.exit(0);
}
process.on('SIGINT', () => void sair());
process.on('SIGTERM', () => void sair());
