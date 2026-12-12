// Caixa de remédios: WeMos D1 R1 (ESP8266) + reed + buzzer + LED.
// Na Arduino IDE, use a MESMA placa selecionada no código anterior (D1 R1). Bibliotecas: PubSubClient e ArduinoJson (v7).
// O contrato de mensagens é o mesmo de src/contrato.ts.
// Display: LCD 16x2 I2C (endereco 0x27 ou 0x3F) nos pinos SDA/SCL. Biblioteca: "LiquidCrystal I2C".
#include <ESP8266WiFi.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include "segredos.h"  // WIFI_NOME, WIFI_SENHA e MQTT_HOST (fora do Git)

// Campos opcionais de segredos.h: se nao existirem, valem estes.
#ifndef MQTT_PORTA
#define MQTT_PORTA 1883
#endif
#ifndef MQTT_USUARIO
#define MQTT_USUARIO ""
#endif
#ifndef MQTT_SENHA
#define MQTT_SENHA ""
#endif

// ---- Mesmos pinos do código que já funciona na caixa ----
const int PIN_SENSOR = D6;
// ATENCAO: na D1 R1 o D3 e o MESMO pino do SCL (GPIO5), que o display usa.
// Por isso o LED foi para o GPIO13 (pino D11/MOSI, tambem chamado D7). Mude o fio.
const int PIN_LED    = 13;
const int PIN_BUZZER = D5;

const bool SOM_AO_ABRIR = true;  // toca também ao abrir a tampa fora do horário

// ---- Display LCD 16x2 I2C ----
const int PIN_SDA = 4;   // D14/SDA (GPIO4)
const int PIN_SCL = 5;   // D15/SCL (GPIO5)
const unsigned long TEMPO_MENSAGEM = 5000;  // quanto "Dose registrada" fica na tela

// Toque do alarme: frequência em Hz (0 = pausa) e duração em ms.
const int NOTAS[]  = { 523, 659, 784,   0, 784, 659, 880,   0 };
const int TEMPOS[] = { 150, 150, 220, 100, 150, 150, 300, 600 };
const int TOTAL_NOTAS = sizeof(NOTAS) / sizeof(NOTAS[0]);

// ETAPA 4: o ID passara a vir do chip (ver iniciarIdentidade), para cada dispenser ser unico.
// Por enquanto fica "disp01" porque a central e a interface esperam esse nome.
const char* ID_FIXO = "disp01";
const int TOTAL_DIVISORIAS = 4;  // igual a TOTAL_DIVISORIAS em src/contrato.ts
const unsigned long LIMITE_ALARME = 30UL * 60UL * 1000UL;

// ---- Configuracao (redes e broker) ----
// Tudo que o usuario final vai poder mudar fica neste struct. Hoje ele e preenchido com
// segredos.h; na ETAPA 2 so a funcao carregarConfig() muda (passa a ler do LittleFS).
const int MAX_REDES = 5;  // a placa tem pouca RAM: poucas redes bastam
struct Rede {
  char ssid[33];   // o Wi-Fi aceita ate 32 caracteres no nome
  char senha[65];  // e ate 64 na senha
};
struct Config {
  Rede redes[MAX_REDES];
  int totalRedes;
  char brokerHost[65];
  uint16_t brokerPorta;
  char brokerUsuario[33];
  char brokerSenha[65];
};
Config config;
String idDispositivo;  // usado nos topicos MQTT

WiFiClient rede;
PubSubClient mqtt(rede);

String tOnline, tStatus, tEvento, tComando;
String alarmeId;               // vazio = sem alarme
int alarmeDivisoria = 0;
unsigned long alarmeInicio = 0;
String pendenteId;             // abertura ainda não enviada (sem conexão)
int pendenteDivisoria = 0;
String feitos[10];             // doses já atendidas
uint8_t proximoFeito = 0;
bool tampaAberta = false, leituraAnterior = false, tocando = false, repetir = false;
int notaAtual = -1;
unsigned long notaInicio = 0, notaDuracao = 0;
unsigned long mudouEm = 0, ultimaTentativa = 0, ultimoStatus = 0;
bool redeConfigurada = true, mqttEstava = false, avisouTampa = false;
int wifiAnterior = -1;
unsigned long ultimoWifi = 0, ultimoResumo = 0, abertaDesde = 0;
LiquidCrystal_I2C* lcd = nullptr;
uint8_t lcdEndereco = 0;
bool lcdOk = false, avisouLcd = false, mensagemAtiva = false;
char lcdAtual[2][17] = { "", "" };
int mensagemDivisoria = 0;
unsigned long ultimaVerificacaoLcd = 0, mensagemDesde = 0;

// O som é tocado nota a nota, sem delay(), para o Wi-Fi e o sensor continuarem funcionando.
void iniciarToque(bool emRepeticao) {
  tocando = true;
  repetir = emRepeticao;
  notaAtual = -1;
  notaDuracao = 0;
}

void pararToque() {
  tocando = false;
  noTone(PIN_BUZZER);
}

void atualizarToque() {
  if (!tocando || millis() - notaInicio < notaDuracao) return;
  if (++notaAtual >= TOTAL_NOTAS) {
    if (!repetir) { pararToque(); return; }
    notaAtual = 0;
  }
  notaInicio = millis();
  notaDuracao = TEMPOS[notaAtual] * 5 / 4;
  if (NOTAS[notaAtual] == 0) noTone(PIN_BUZZER);
  else tone(PIN_BUZZER, NOTAS[notaAtual], TEMPOS[notaAtual]);
}

void atualizarLed() {
  bool piscando = !alarmeId.isEmpty() && (millis() / 500) % 2 == 0;
  digitalWrite(PIN_LED, (tampaAberta || piscando) ? HIGH : LOW);
}

void pararAlarme() {
  alarmeId = "";
  pararToque();
}

const char* erroWifi(int estado) {
  switch (estado) {
    case WL_NO_SSID_AVAIL:   return "rede nao encontrada (confira o nome e se e 2,4 GHz)";
    case WL_CONNECT_FAILED:  return "falha ao conectar";
    case 6:                  return "senha errada";  // WL_WRONG_PASSWORD
    case WL_CONNECTION_LOST: return "conexao perdida";
    case WL_DISCONNECTED:    return "desconectado, tentando";
    default:                 return "aguardando";
  }
}

const char* erroMqtt(int estado) {
  switch (estado) {
    case -4: return "broker nao respondeu a tempo";
    case -3: return "conexao com o broker perdida";
    case -2: return "broker inacessivel (IP errado, broker desligado ou firewall)";
    case 4:  return "usuario ou senha recusados";
    case 5:  return "nao autorizado";
    default: return "erro de conexao";
  }
}

bool publicar(const String& topico, const char* texto, bool reter) {
  if (!mqtt.connected()) return false;
  if (mqtt.publish(topico.c_str(), texto, reter)) return true;
  Serial.printf("[ERRO] nao publicou em %s\n", topico.c_str());
  return false;
}

void enviarStatus() {
  ultimoStatus = millis();
  JsonDocument doc;
  doc["rssi"] = WiFi.RSSI();
  doc["tampaAberta"] = tampaAberta;
  char texto[96];
  serializeJson(doc, texto);
  publicar(tStatus, texto, true);
}

bool enviarEvento(const char* tipo, int divisoria, const String& doseId) {
  JsonDocument doc;
  doc["tipo"] = tipo;
  doc["divisoria"] = divisoria;
  doc["doseId"] = doseId;
  char texto[128];
  serializeJson(doc, texto);
  return publicar(tEvento, texto, false);
}

bool jaFeito(const String& id) {
  for (const String& f : feitos) if (f == id) return true;
  return false;
}

void aoReceber(char*, byte* dados, unsigned int tamanho) {
  JsonDocument doc;
  DeserializationError erro = deserializeJson(doc, dados, tamanho);
  if (erro) { Serial.printf("[ERRO] comando com JSON invalido: %s\n", erro.c_str()); return; }
  if (doc["tipo"] != "alertar") { Serial.println("[ERRO] comando desconhecido"); return; }
  String id = doc["doseId"] | "";
  int divisoria = doc["divisoria"] | 0;
  if (id.isEmpty() || id.length() > 20 || divisoria < 1 || divisoria > TOTAL_DIVISORIAS) {
    Serial.println("[ERRO] comando sem doseId ou divisoria validos");
    return;
  }
  // Dose ja atendida: a central so repete o comando se nao recebeu o "aberta" (mensagem perdida
  // numa queda de rede). Reenvia; a central ignora um "aberta" repetido.
  if (jaFeito(id)) {
    Serial.println("[AVISO] dose ja atendida: reenviando a abertura");
    enviarEvento("aberta", divisoria, id);
    return;
  }
  if (id != alarmeId) {
    alarmeId = id;
    alarmeDivisoria = divisoria;
    alarmeInicio = millis();
    iniciarToque(true);
    Serial.printf("Alarme: divisoria %d\n", divisoria);
  }
  enviarEvento("alertando", alarmeDivisoria, alarmeId);
}

/// ETAPA 2: trocar por ESP8266WiFiMulti, cadastrando todas as config.redes
// (ele testa as que estao ao alcance e fica com a de sinal mais forte).
void iniciarWifi() {
  WiFi.begin(config.redes[0].ssid, config.redes[0].senha);
}

// Informa cada mudanca do Wi-Fi e tenta de novo se ficar 30 s sem conexao.
void verificarWifi() {
  if (!redeConfigurada) return;
  int estado = WiFi.status();
  if (estado != wifiAnterior) {
    wifiAnterior = estado;
    ultimoWifi = millis();
    if (estado == WL_CONNECTED) Serial.printf("[OK] Wi-Fi conectado. IP da placa: %s\n", WiFi.localIP().toString().c_str());
    else Serial.printf("[ERRO] Wi-Fi: %s\n", erroWifi(estado));
  } else if (estado != WL_CONNECTED && millis() - ultimoWifi > 30000) {
    ultimoWifi = millis();
    Serial.printf("[ERRO] Wi-Fi: %s. Tentando de novo...\n", erroWifi(estado));
    iniciarWifi();
  }
}

void conectar() {
  if (!redeConfigurada || WiFi.status() != WL_CONNECTED || millis() - ultimaTentativa < 5000) return;
  ultimaTentativa = millis();
  String cliente = String("caixa-") + idDispositivo;
  // Usuario e senha vazios = broker sem login (o broker local de hoje).
  const char* usuario = config.brokerUsuario[0] ? config.brokerUsuario : nullptr;
  const char* senha = config.brokerSenha[0] ? config.brokerSenha : nullptr;
  // Last Will: se a caixa cair, o broker publica "0" sozinho.
  if (!mqtt.connect(cliente.c_str(), usuario, senha, tOnline.c_str(), 1, true, "0")) {
    Serial.printf("[ERRO] MQTT (%d): %s\n", mqtt.state(), erroMqtt(mqtt.state()));
    return;
  }
  Serial.println("[OK] MQTT conectado");
  mqttEstava = true;
  publicar(tOnline, "1", true);
  if (!mqtt.subscribe(tComando.c_str(), 1)) {
    Serial.println("[ERRO] nao assinou o topico de comando, reconectando");
    mqtt.disconnect();
    return;
  }
  enviarStatus();
}

// ---- Display ----
bool existeI2C(uint8_t endereco) {
  Wire.beginTransmission(endereco);
  return Wire.endTransmission() == 0;
}

// Procura o display em 0x27 e, se nao achar, em 0x3F (os dois enderecos mais comuns).
void iniciarLcd() {
  ultimaVerificacaoLcd = millis();
  uint8_t endereco = existeI2C(0x27) ? 0x27 : existeI2C(0x3F) ? 0x3F : 0;
  if (!endereco) {
    if (!avisouLcd) Serial.println("[AVISO] display LCD nao encontrado (0x27 e 0x3F): seguindo sem tela");
    avisouLcd = true;
    lcdOk = false;
    return;
  }
  delete lcd;
  lcd = new LiquidCrystal_I2C(endereco, 16, 2);
  lcd->init();
  lcd->backlight();
  lcdEndereco = endereco;
  lcdOk = true;
  avisouLcd = false;
  lcdAtual[0][0] = lcdAtual[1][0] = 0;  // forca redesenhar tudo
  Serial.printf("[OK] Display LCD em 0x%02X\n", endereco);
}

// A cada 10 s confere se o display ainda responde; se sumiu, tenta de novo.
void verificarLcd() {
  if (millis() - ultimaVerificacaoLcd < 10000) return;
  if (lcdOk && existeI2C(lcdEndereco)) { ultimaVerificacaoLcd = millis(); return; }
  if (lcdOk) { Serial.println("[ERRO] display LCD parou de responder"); lcdOk = false; }
  iniciarLcd();
}

// So escreve quando o texto muda: evita piscar e deixa o loop livre.
void escreverLinha(int linha, const char* texto) {
  char buf[17];
  snprintf(buf, sizeof buf, "%-16.16s", texto);
  if (strcmp(buf, lcdAtual[linha]) == 0) return;
  lcd->setCursor(0, linha);
  lcd->print(buf);
  strcpy(lcdAtual[linha], buf);
}

// O display nao tem acentos. Prioridade: alarme > dose registrada > estado da caixa.
void atualizarTela() {
  if (!lcdOk) return;
  if (mensagemAtiva && millis() - mensagemDesde >= TEMPO_MENSAGEM) mensagemAtiva = false;
  char l0[24], l1[24];
  if (!alarmeId.isEmpty()) {
    strcpy(l0, "HORA DO REMEDIO");
    snprintf(l1, sizeof l1, "Divisoria %d", alarmeDivisoria);
  } else if (mensagemAtiva) {
    strcpy(l0, "Dose registrada");
    snprintf(l1, sizeof l1, "Divisoria %d", mensagemDivisoria);
  } else {
    strcpy(l0, tampaAberta ? "Tampa aberta" : "Caixa Remedios");
    strcpy(l1, !redeConfigurada ? "Wi-Fi nao config"
               : WiFi.status() != WL_CONNECTED ? "Sem Wi-Fi"
               : !mqtt.connected() ? "Sem broker" : "Online");
  }
  escreverLinha(0, l0);
  escreverLinha(1, l1);
}

// Resumo a cada 10 s: serve para saber se o codigo esta rodando e o que o sensor le.
void resumo() {
  if (millis() - ultimoResumo < 10000) return;
  ultimoResumo = millis();
  Serial.printf("[estado] sensor=%s tampa=%s wifi=%s mqtt=%s alarme=%s lcd=%s\n",
                digitalRead(PIN_SENSOR) == HIGH ? "HIGH" : "LOW",
                tampaAberta ? "aberta" : "fechada",
                WiFi.status() == WL_CONNECTED ? "ok" : "nao",
                mqtt.connected() ? "ok" : "nao",
                alarmeId.isEmpty() ? "nao" : "sim",
                lcdOk ? "ok" : "nao");
}

void verificarTampaEsquecida() {
  if (!tampaAberta || avisouTampa || millis() - abertaDesde < 5UL * 60UL * 1000UL) return;
  avisouTampa = true;
  Serial.println("[AVISO] tampa aberta ha 5 min (confira o ima e o sensor)");
}

void lerTampa() {
  bool leitura = digitalRead(PIN_SENSOR) == HIGH;
  if (leitura != leituraAnterior) { leituraAnterior = leitura; mudouEm = millis(); }
  if (millis() - mudouEm < 80 || leitura == tampaAberta) return;  // anti-repique

  tampaAberta = leitura;
  abertaDesde = millis();
  avisouTampa = false;
  Serial.println(tampaAberta ? "Tampa aberta" : "Tampa fechada");
  enviarStatus();
  if (tampaAberta && !alarmeId.isEmpty()) {         // dose retirada durante o alarme
    feitos[proximoFeito] = alarmeId;
    proximoFeito = (proximoFeito + 1) % 10;
    pendenteId = alarmeId;
    pendenteDivisoria = alarmeDivisoria;
    mensagemDivisoria = alarmeDivisoria;   // "Dose registrada" no display
    mensagemDesde = millis();
    mensagemAtiva = true;
    pararAlarme();
  } else if (tampaAberta && SOM_AO_ABRIR) {
    iniciarToque(false);
  } else if (!tampaAberta && alarmeId.isEmpty()) {  // fechar não cala um alarme pendente
    pararToque();
  }
}

// ---- Configuracao ----
// ETAPA 2: ler /config.json do LittleFS; se nao existir, voltar com totalRedes = 0.
// Hoje: copia os valores de segredos.h para o struct.
void carregarConfig() {
  memset(&config, 0, sizeof config);
  if (strcmp(WIFI_NOME, "NOME_DA_REDE") != 0) {
    strlcpy(config.redes[0].ssid, WIFI_NOME, sizeof config.redes[0].ssid);
    strlcpy(config.redes[0].senha, WIFI_SENHA, sizeof config.redes[0].senha);
    config.totalRedes = 1;
  }
  strlcpy(config.brokerHost, MQTT_HOST, sizeof config.brokerHost);
  config.brokerPorta = MQTT_PORTA;
  strlcpy(config.brokerUsuario, MQTT_USUARIO, sizeof config.brokerUsuario);
  strlcpy(config.brokerSenha, MQTT_SENHA, sizeof config.brokerSenha);
  redeConfigurada = config.totalRedes > 0;
}

// O numero do chip e diferente em cada ESP8266: serve de "numero de serie".
void iniciarIdentidade() {
  idDispositivo = ID_FIXO;  // ETAPA 4: idDispositivo = "disp-" + String(ESP.getChipId(), HEX);
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println("=== Caixa de remedios v2 ===");
  Serial.printf("Motivo do ultimo reinicio: %s\n", ESP.getResetReason().c_str());
  pinMode(PIN_SENSOR, INPUT);
  pinMode(PIN_LED, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_LED, LOW);
  noTone(PIN_BUZZER);
  Wire.begin(PIN_SDA, PIN_SCL);
  iniciarLcd();

  // Sem isto o ESP8266 grava a ultima rede na flash por conta propria e reconecta
  // nela sozinho no boot, passando por cima da nossa lista de redes.
  WiFi.persistent(false);
  carregarConfig();
  iniciarIdentidade();

  String base = String("dispenser/") + idDispositivo + "/";
  tOnline = base + "online";
  tStatus = base + "status";
  tEvento = base + "evento";
  tComando = base + "comando";

  tampaAberta = leituraAnterior = digitalRead(PIN_SENSOR) == HIGH;
  abertaDesde = millis();
  WiFi.mode(WIFI_STA);
  if (redeConfigurada) iniciarWifi();
  else Serial.println("[AVISO] Wi-Fi nao preenchido em segredos.h: funcionando so com a tampa");
  rede.setTimeout(1000);  // broker fora do ar não pode travar a caixa
  mqtt.setServer(config.brokerHost, config.brokerPorta);
  mqtt.setSocketTimeout(2);  // padrao 15 s: um broker travado pararia som, LED e sensor
  mqtt.setCallback(aoReceber);
}

void loop() {
  verificarWifi();
  if (!mqtt.connected()) {
    if (mqttEstava) {
      mqttEstava = false;
      Serial.printf("[ERRO] MQTT caiu: %s\n", erroMqtt(mqtt.state()));
    }
    conectar();
  }
  mqtt.loop();
  lerTampa();

  if (!pendenteId.isEmpty() && enviarEvento("aberta", pendenteDivisoria, pendenteId)) pendenteId = "";
  if (mqtt.connected() && millis() - ultimoStatus > 10000) enviarStatus();

  if (!alarmeId.isEmpty() && millis() - alarmeInicio > LIMITE_ALARME) {
    Serial.println("[AVISO] alarme encerrado: 30 min sem abrir a tampa");
    pararAlarme();
  }
  verificarTampaEsquecida();
  resumo();
  atualizarToque();
  atualizarLed();
  verificarLcd();
  atualizarTela();
}
