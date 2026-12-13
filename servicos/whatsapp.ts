// Serviço que envia por WhatsApp os avisos publicados pelo app no MQTT.
// Usa whatsapp-web.js: conecta como "aparelho conectado" de uma conta comum, com login por QR code.
//   npm run whatsapp                        envia de verdade
//   WHATSAPP_SIMULADO=1 npm run whatsapp    só mostra as mensagens no terminal
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import mqtt from 'mqtt';
import qrcode from 'qrcode-terminal';
import wweb from 'whatsapp-web.js';
import { lerAviso, topicos, type StatusWhatsApp } from '../src/contrato';
import { Despachante, type Enviador } from './avisos';
import { loginBroker } from './ambiente';

const id = process.env.DEVICE_ID ?? 'disp01';
const simulado = process.env.WHATSAPP_SIMULADO === '1';
const sessao = process.env.WHATSAPP_SESSAO ?? '.wwebjs_auth';
// Com sessão salva, o WhatsApp Web restaura o login e sincroniza as conversas antes de responder;
// os 30 s padrão da biblioteca não bastam. 2 minutos, ou o valor de WHATSAPP_TIMEOUT_MS.
const tempoLimite = Number(process.env.WHATSAPP_TIMEOUT_MS ?? 120_000);
// LocalAuth guarda o perfil do Chrome em <sessao>/session. Um perfil que mostrou o QR e nunca foi
// escaneado fica preso na próxima abertura (a página não chega nem a mostrar o QR de novo).
// Por isso a marca abaixo só é escrita depois de um login de verdade, e sem ela o perfil é descartado.
const perfil = join(sessao, 'session');
const marca = join(sessao, 'conectado.txt');
const t = topicos(id);

const mq = mqtt.connect(process.env.MQTT_URL ?? 'mqtt://localhost:1883', {
  ...loginBroker(),
  will: { topic: t.whatsapp, payload: Buffer.from('desligado'), qos: 1, retain: true },
});
let status: StatusWhatsApp = 'iniciando';
function publicarStatus(s: StatusWhatsApp) {
  status = s;
  if (mq.connected) mq.publish(t.whatsapp, s, { qos: 1, retain: true });
  console.log(`[estado] WhatsApp: ${s}`);
}

let enviador: Enviador;
let encerrar = async () => {};
let despachante: Despachante;

if (simulado) {
  enviador = {
    async enviar(numero, texto) {
      console.log(`\n[SIMULADO] para +${numero}:\n${texto}\n`);
      return 'enviado';
    },
  };
} else {
  const cliente = new wweb.Client({
    // Sessão salva: o QR só é pedido uma vez. Dá acesso à conta: nunca versionar.
    authStrategy: new wweb.LocalAuth({ dataPath: sessao }),
    authTimeoutMs: tempoLimite,
    puppeteer: { headless: true, args: process.env.WHATSAPP_SEM_SANDBOX === '1' ? ['--no-sandbox'] : [] },
  });
  cliente.on('qr', (qr: string) => {
    console.log('\nNo celular: WhatsApp › Aparelhos conectados › Conectar aparelho, e escaneie:\n');
    qrcode.generate(qr, { small: true });
    publicarStatus('aguardando_qr');
  });
  cliente.on('authenticated', () => console.log('[OK] QR aceito, carregando conversas...'));
  cliente.on('auth_failure', (msg: string) => {
    console.error(`[ERRO] login recusado: ${msg}`);
    rmSync(marca, { force: true });
  });
  cliente.on('ready', () => {
    console.log('[OK] WhatsApp conectado');
    writeFileSync(marca, new Date().toISOString());
    publicarStatus('conectado');
    despachante.pronto = true;
    void despachante.processar();
  });
  cliente.on('disconnected', (motivo: string) => {
    console.error(`[ERRO] WhatsApp desconectado: ${motivo}. Reiniciando...`);
    if (motivo === 'LOGOUT') rmSync(marca, { force: true }); // saiu pelo celular: vai pedir QR de novo
    despachante.pronto = false;
    publicarStatus('iniciando');
    void cliente.destroy().catch(() => {}).then(() => cliente.initialize());
  });
  enviador = {
    async enviar(numero, texto) {
      // getNumberId resolve o número real da conta (ex.: celulares antigos sem o 9 extra).
      const contato = await cliente.getNumberId(numero);
      if (!contato) return 'sem_whatsapp';
      await cliente.sendMessage(contato._serialized, texto);
      return 'enviado';
    },
  };
  encerrar = () => cliente.destroy();
  if (existsSync(perfil) && !existsSync(marca)) {
    console.log('[estado] a sessão salva nunca concluiu o login (QR não escaneado): começando do zero');
    rmSync(perfil, { recursive: true, force: true });
  }
  console.log(existsSync(perfil)
    ? `[estado] abrindo a sessão salva em ${sessao} (pode levar até ${tempoLimite / 1000} s)...`
    : '[estado] sem sessão salva: um QR code vai aparecer');
  cliente.initialize().catch(async (erro: unknown) => {
    const texto = String(erro);
    console.error(`[ERRO] não foi possível abrir o WhatsApp Web: ${texto}`);
    if (/timeout|Waiting failed/i.test(texto)) {
      console.error(`O WhatsApp Web não terminou de carregar em ${tempoLimite / 1000} s.`);
      console.error('- Confira a internet e rode de novo (a primeira abertura após o QR costuma demorar mais).');
      console.error('- Para esperar mais: WHATSAPP_TIMEOUT_MS=300000 npm run whatsapp');
      console.error(`- Se repetir, a sessão salva pode estar corrompida: apague a pasta ${sessao} e escaneie o QR de novo.`);
      console.error('- Mantenha este terminal aberto enquanto escaneia: o QR expira e a sessão só vale depois do login.');
    } else if (/sandbox|Failed to launch/i.test(texto)) {
      console.error('O Chrome não abriu. Tente: WHATSAPP_SEM_SANDBOX=1 npm run whatsapp');
    } else if (/Could not find Chrome/i.test(texto)) {
      console.error('Chrome não instalado. Rode: npx puppeteer browsers install chrome');
    } else if (/already running/i.test(texto)) {
      console.error('Outro "npm run whatsapp" está usando a mesma sessão. Feche-o antes.');
    }
    await cliente.destroy().catch(() => {}); // não deixa o Chrome aberto segurando a sessão
    process.exit(1);
  });
}

despachante = new Despachante(enviador, { fusoHorario: process.env.TZ });
despachante.pronto = simulado;

mq.on('connect', () => {
  console.log(`[OK] MQTT conectado; ouvindo ${t.aviso}`);
  mq.subscribe(t.aviso, { qos: 1 });
  publicarStatus(simulado ? 'conectado' : status);
});
mq.on('error', (erro) => console.error(`[ERRO] MQTT: ${erro.message}`));
mq.on('message', (_topico, dados) => {
  const aviso = lerAviso(dados.toString());
  if (!aviso) { console.error('[ERRO] aviso com formato inválido, ignorado'); return; }
  const n = despachante.receber(aviso);
  if (n) console.log(`[aviso] ${aviso.id} → ${n} destinatário(s)`);
  void despachante.processar();
});

// Mensagens que ficaram no limite de envio ou falharam são tentadas de novo.
setInterval(() => void despachante.processar(), 30_000);

// Fecha o Chrome primeiro: se ele ficar aberto, a sessão fica travada para a próxima vez.
// O MQTT não pode segurar a saída (broker fora do ar): há um limite de 5 s e o 2º Ctrl+C sai na hora.
let saindo = false;
async function sair() {
  if (saindo) process.exit(1);
  saindo = true;
  console.log('\nEncerrando... (Ctrl+C de novo para forçar)');
  setTimeout(() => process.exit(1), 5000).unref();
  await encerrar().catch(() => {});
  if (mq.connected) await mq.publishAsync(t.whatsapp, 'desligado', { qos: 1, retain: true }).catch(() => {});
  await mq.endAsync(true).catch(() => {});
  process.exit(0);
}
process.on('SIGINT', () => void sair());
process.on('SIGTERM', () => void sair());
