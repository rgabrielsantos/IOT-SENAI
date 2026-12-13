// Caixa de remédios: WeMos D1 R1 (ESP8266) + reed + buzzer + LED.
// Na Arduino IDE, use a MESMA placa selecionada no código anterior (D1 R1). Bibliotecas: PubSubClient e ArduinoJson (v7).
// O contrato de mensagens é o mesmo de src/contrato.ts.
// Display: LCD 16x2 I2C (endereco 0x27 ou 0x3F) nos pinos SDA/SCL. Biblioteca: "LiquidCrystal I2C".
//
// Roteiro da configuracao pelo usuario final (cada etapa marcada no codigo com "ETAPA n"):
//   1. Duplo reset entra no modo configuracao ............................ PRONTO
//   2. Config (varias redes + broker) salva no LittleFS ................... PRONTO
//   3. Portal cativo: a placa vira ponto de acesso e serve a pagina ....... PRONTO
//   4. Broker na nuvem (TLS) e ID gerado pelo chip ........................ PRONTO
//
// Comandos pelo Monitor Serial (115200, final de linha "Nova linha"); digite "ajuda".
#include <ESP8266WiFi.h>
#include <ESP8266WebServer.h>  // estes quatro ja vem com a placa ESP8266: nao precisa instalar
#include <DNSServer.h>
#include <LittleFS.h>
#include <WiFiClientSecure.h>
#include <time.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include "segredos.h"      // WIFI_NOME, WIFI_SENHA e MQTT_HOST (fora do Git)
#include "certificados.h"  // certificados raiz publicos para o TLS (ETAPA 4)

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

const int TOTAL_DIVISORIAS = 4;  // igual a TOTAL_DIVISORIAS em src/contrato.ts
const unsigned long LIMITE_ALARME = 30UL * 60UL * 1000UL;

// ---- Configuracao (redes e broker) ----
// Tudo que o usuario final pode mudar fica neste struct. Ele vem do arquivo /config.json,
// gravado na flash da placa (LittleFS). Sem o arquivo, vale o segredos.h ("de fabrica").
const char* ARQUIVO_CONFIG = "/config.json";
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
bool fsOk = false;            // o sistema de arquivos montou?
bool configDoArquivo = false;  // a config atual veio do /config.json (e nao do segredos.h)?

// ---- Busca de rede ----
// A placa procura (scan) as redes ao alcance e conecta na salva de sinal mais forte.
// O scan roda "em segundo plano": o loop continua tocando o alarme e lendo a tampa.
const unsigned long ESPERA_WIFI = 30000;  // sem conexao por este tempo: procura de novo
bool buscandoRede = false;  // um scan esta em andamento
bool buscarAgora = true;    // procurar ja, sem esperar ESPERA_WIFI (boot ou rede nova)
// Entrar no modo config sozinho: se desde que ligou a placa NUNCA conectou e ja tentou
// MAX_TENTATIVAS vezes (rede fora do alcance ou senha errada), o usuario precisa configurar.
// Se ja conectou alguma vez, a queda e passageira (roteador reiniciando): so tenta de novo.
const int MAX_TENTATIVAS = 3;
int tentativasWifi = 0;
bool jaConectou = false;

// ---- Portal de configuracao (ETAPA 3) ----
// No modo config a placa vira um ponto de acesso (sem senha) e responde TODO nome de site
// com o proprio IP (DNSServer). Por isso o celular abre a pagina sozinho: e o "portal cativo",
// o mesmo truque do Wi-Fi de aeroporto.
const IPAddress IP_PORTAL(192, 168, 4, 1);
const unsigned long TEMPO_CONFIG = 5UL * 60UL * 1000UL;  // 5 min sem ninguem usar: volta ao normal
ESP8266WebServer servidor(80);
DNSServer dns;
unsigned long ultimaAtividade = 0;  // ultima vez que alguem abriu ou enviou a pagina
unsigned long reiniciarEm = 0;      // 0 = nao; senao, o millis() em que a placa reinicia
const int MAX_VISTAS = 15;          // redes ao alcance mostradas na pagina
String vistas[MAX_VISTAS];
int32_t vistasSinal[MAX_VISTAS];
int totalVistas = 0;
void iniciarModoConfig();  // definida mais abaixo, mas usada antes, em verificarWifi()

// ---- Comandos pelo Monitor Serial ----
char linhaSerial[160];
size_t tamanhoLinha = 0;

// ---- Modo de funcionamento ----
enum Modo { MODO_NORMAL, MODO_CONFIG };
Modo modo = MODO_NORMAL;
String idDispositivo;   // usado nos topicos MQTT, ex.: "disp-a1b2c3" (ETAPA 4)
String nomeRedeConfig;  // nome do ponto de acesso no modo config, ex.: "Dispenser-a1b2c3"

// ---- Duplo reset (ETAPA 1) ----
// A memoria RTC do ESP8266 sobrevive ao botao de reset, mas apaga quando falta energia.
// No boot gravamos uma "marca" nela e a apagamos depois de JANELA_RESET. Se o botao for
// apertado de novo dentro da janela, o proximo boot encontra a marca: e o duplo reset.
// Os primeiros 128 bytes (blocos 0 a 31) da memoria RTC sao do OTA: usamos o bloco 32.
const uint32_t RTC_BLOCO = 32;
const uint32_t MARCA_RESET = 0xD15FE4A1;  // numero "magico": lixo na memoria nunca bate com ele
const unsigned long JANELA_RESET = 3000;
bool janelaReset = false;  // true enquanto um 2o reset ainda levaria ao modo config

// ---- Broker (ETAPA 4) ----
// Porta 8883 = MQTT com TLS: a conexao vai criptografada e a placa confere o certificado do
// servidor. Assim ninguem no caminho (Wi-Fi do shopping, por exemplo) le a senha do broker
// nem se passa por ele. Qualquer outra porta (1883, o broker do PC) = conexao comum.
const uint16_t PORTA_TLS = 8883;
bool usarTls = false;
WiFiClient redeComum;
BearSSL::WiFiClientSecure redeSegura;
BearSSL::X509List* raizes = nullptr;  // certificados em que a placa confia (certificados.h)
bool esperandoRelogio = false;
// Broker fora do ar: a espera entre tentativas dobra a cada falha (5, 10, 20... ate 60 s).
// Cada tentativa trava o loop por ate alguns segundos; tentar sem parar picotaria o alarme.
const unsigned long ESPERA_MQTT_MIN = 5000, ESPERA_MQTT_MAX = 60000;
unsigned long esperaMqtt = ESPERA_MQTT_MIN;
PubSubClient mqtt;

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
    case -2: return "broker inacessivel (endereco errado, broker desligado, firewall ou TLS recusado)";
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

// Por que nao usar a ESP8266WiFiMulti? Ela faz o mesmo, mas o run() dela TRAVA o loop por
// varios segundos enquanto procura e conecta: o alarme parava de tocar e a tampa nao era lida.
// Aqui o scan e assincrono: comeca num loop e o resultado e lido num loop seguinte.
void iniciarBusca() {
  WiFi.disconnect();     // para a tentativa anterior (o ESP insiste sozinho na ultima rede)
  WiFi.scanNetworks(true);  // true = assincrono: retorna na hora
  buscandoRede = true;
  ultimoWifi = millis();
  Serial.println("[WIFI] procurando redes salvas...");
}

// O scan terminou? Escolhe, entre as redes salvas que apareceram, a de sinal mais forte.
void terminarBusca() {
  int achadas = WiFi.scanComplete();
  if (achadas == WIFI_SCAN_RUNNING) return;  // ainda procurando: volta no proximo loop
  buscandoRede = false;
  ultimoWifi = millis();
  int melhor = -1;
  int32_t melhorSinal = -1000;
  for (int i = 0; i < achadas; i++) {      // achadas < 0 (scan falhou) nao entra no for
    for (int r = 0; r < config.totalRedes; r++) {
      if (WiFi.SSID(i) == config.redes[r].ssid && WiFi.RSSI(i) > melhorSinal) {
        melhor = r;
        melhorSinal = WiFi.RSSI(i);
      }
    }
  }
  if (melhor < 0) {
    // Se a placa nunca conectou, verificarWifi() conta as tentativas e abre o modo config.
    Serial.printf("[ERRO] Wi-Fi: nenhuma das %d rede(s) salva(s) esta ao alcance (%d encontradas). "
                  "Nova busca em %lu s\n", config.totalRedes, max(achadas, 0), ESPERA_WIFI / 1000);
    // Mostra entre aspas o que a placa enxerga: ajuda a achar maiuscula ou espaco diferente.
    for (int i = 0; i < achadas; i++)
      Serial.printf("  encontrada: \"%s\" (%d dBm)\n", WiFi.SSID(i).c_str(), WiFi.RSSI(i));
    for (int r = 0; r < config.totalRedes; r++)
      Serial.printf("  salva:      \"%s\"\n", config.redes[r].ssid);
  }
  WiFi.scanDelete();  // libera a RAM da lista de redes
  if (melhor < 0) return;
  Serial.printf("[WIFI] conectando em \"%s\" (sinal %d dBm)\n", config.redes[melhor].ssid, melhorSinal);
  WiFi.begin(config.redes[melhor].ssid, config.redes[melhor].senha);
}

// Informa cada mudanca do Wi-Fi e procura de novo se ficar ESPERA_WIFI sem conexao.
void verificarWifi() {
  if (!redeConfigurada) return;
  int estado = WiFi.status();
  if (estado != wifiAnterior) {
    wifiAnterior = estado;
    ultimoWifi = millis();
    if (estado == WL_CONNECTED) {
      jaConectou = true;
      tentativasWifi = 0;
      Serial.printf("[OK] Wi-Fi conectado em \"%s\". IP da placa: %s\n",
                    WiFi.SSID().c_str(), WiFi.localIP().toString().c_str());
    }
    // Logo apos o WiFi.begin() o estado fica "desconectado" por alguns segundos enquanto
    // negocia com o roteador: isso e normal, nao e erro. So avisa os estados de falha.
    else if (!buscandoRede && estado != WL_DISCONNECTED && estado != WL_IDLE_STATUS)
      Serial.printf("[ERRO] Wi-Fi: %s\n", erroWifi(estado));
  }
  if (estado == WL_CONNECTED) return;
  if (buscandoRede) { terminarBusca(); return; }
  if (buscarAgora || millis() - ultimoWifi > ESPERA_WIFI) {
    buscarAgora = false;
    if (!jaConectou && ++tentativasWifi > MAX_TENTATIVAS) {
      Serial.printf("[WIFI] %d tentativas sem conectar desde que ligou: entrando no modo config\n", MAX_TENTATIVAS);
      iniciarModoConfig();
      return;
    }
    iniciarBusca();
  }
}

// O certificado tem data de validade: sem saber a hora, a placa nao consegue conferi-lo.
// A hora vem da internet (NTP) logo depois que o Wi-Fi conecta; qualquer data depois de
// 2023 serve para saber que ela ja chegou (antes disso o relogio marca 1970).
bool relogioCerto() {
  return time(nullptr) > 1700000000;
}

void conectar() {
  if (!redeConfigurada || WiFi.status() != WL_CONNECTED || millis() - ultimaTentativa < esperaMqtt) return;
  if (usarTls && !relogioCerto()) {
    if (!esperandoRelogio) Serial.println("[TLS] acertando o relogio pela internet (NTP)...");
    esperandoRelogio = true;
    return;
  }
  if (esperandoRelogio) { esperandoRelogio = false; Serial.println("[OK] relogio acertado"); }
  ultimaTentativa = millis();
  String cliente = String("caixa-") + idDispositivo;
  // Usuario e senha vazios = broker sem login (o broker local de hoje).
  const char* usuario = config.brokerUsuario[0] ? config.brokerUsuario : nullptr;
  const char* senha = config.brokerSenha[0] ? config.brokerSenha : nullptr;
  // Last Will: se a caixa cair, o broker publica "0" sozinho.
  if (!mqtt.connect(cliente.c_str(), usuario, senha, tOnline.c_str(), 1, true, "0")) {
    Serial.printf("[ERRO] MQTT (%d): %s\n", mqtt.state(), erroMqtt(mqtt.state()));
    char motivo[80];
    if (usarTls && redeSegura.getLastSSLError(motivo, sizeof motivo))
      Serial.printf("[ERRO] TLS: %s\n", motivo);  // ex.: certificado de outro nome ou vencido
    esperaMqtt = min(esperaMqtt * 2, ESPERA_MQTT_MAX);
    Serial.printf("[MQTT] nova tentativa em %lu s\n", esperaMqtt / 1000);
    return;
  }
  esperaMqtt = ESPERA_MQTT_MIN;
  Serial.printf("[OK] MQTT conectado%s\n", usarTls ? " (TLS)" : "");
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
  if (modo == MODO_CONFIG && reiniciarEm) {
    strcpy(l0, "Reiniciando...");
    strcpy(l1, "Aguarde");
  } else if (modo == MODO_CONFIG) {
    strcpy(l0, "Modo config");
    snprintf(l1, sizeof l1, "%s", nomeRedeConfig.c_str());  // rede que o usuario procura no celular
  } else if (janelaReset) {
    strcpy(l0, "Caixa Remedios");
    strcpy(l1, "Reset 2x: config");
  } else if (!alarmeId.isEmpty()) {
    strcpy(l0, "HORA DO REMEDIO");
    snprintf(l1, sizeof l1, "Divisoria %d", alarmeDivisoria);
  } else if (mensagemAtiva) {
    strcpy(l0, "Dose registrada");
    snprintf(l1, sizeof l1, "Divisoria %d", mensagemDivisoria);
  } else {
    strcpy(l0, tampaAberta ? "Tampa aberta" : "Caixa Remedios");
    strcpy(l1, !redeConfigurada ? "Wi-Fi nao config"
               : buscandoRede ? "Procurando rede"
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
  Serial.printf("[estado] sensor=%s tampa=%s wifi=%s mqtt=%s alarme=%s lcd=%s ram=%u\n",
                digitalRead(PIN_SENSOR) == HIGH ? "HIGH" : "LOW",
                tampaAberta ? "aberta" : "fechada",
                WiFi.status() == WL_CONNECTED ? "ok" : "nao",
                mqtt.connected() ? "ok" : "nao",
                alarmeId.isEmpty() ? "nao" : "sim",
                lcdOk ? "ok" : "nao",
                ESP.getFreeHeap());  // RAM livre: o TLS usa bastante, bom acompanhar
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

// ---- Duplo reset (ETAPA 1) ----
void gravarMarcaReset(uint32_t valor) {
  ESP.rtcUserMemoryWrite(RTC_BLOCO, &valor, sizeof valor);
}

// Chamada uma vez no setup. Devolve true se este boot e o 2o reset dentro da janela.
bool detectarDuploReset() {
  uint32_t marca = 0;
  ESP.rtcUserMemoryRead(RTC_BLOCO, &marca, sizeof marca);
  // So conta o botao de reset: se a placa reiniciou por travamento (watchdog, excecao),
  // dois travamentos seguidos nao podem jogar o usuario no modo config.
  bool foiBotao = ESP.getResetInfoPtr()->reason == REASON_EXT_SYS_RST;
  if (foiBotao && marca == MARCA_RESET) {
    gravarMarcaReset(0);  // consumida: o proximo reset volta ao modo normal
    return true;
  }
  gravarMarcaReset(MARCA_RESET);
  janelaReset = true;
  return false;
}

// Chamada no loop: passada a janela, apaga a marca (um reset depois disso e um reset comum).
void fecharJanelaReset() {
  if (!janelaReset || millis() < JANELA_RESET) return;
  janelaReset = false;
  gravarMarcaReset(0);
  Serial.println("[OK] janela do duplo reset fechada");
}

// ---- Configuracao (ETAPA 2) ----
// Formato do /config.json:
//   {"redes":[{"ssid":"Casa","senha":"..."}],
//    "broker":{"host":"192.168.1.3","porta":1883,"usuario":"","senha":""}}

// Configuracao "de fabrica": a que vem do segredos.h.
void configDeFabrica() {
  memset(&config, 0, sizeof config);
  // Nome vazio (ou o do exemplo) = sem rede de fabrica: a caixa abre o portal no boot.
  // Sem este cuidado, "" virava uma rede salva sem nome, que nunca conecta.
  if (WIFI_NOME[0] && strcmp(WIFI_NOME, "NOME_DA_REDE") != 0) {
    strlcpy(config.redes[0].ssid, WIFI_NOME, sizeof config.redes[0].ssid);
    strlcpy(config.redes[0].senha, WIFI_SENHA, sizeof config.redes[0].senha);
    config.totalRedes = 1;
  }
  strlcpy(config.brokerHost, MQTT_HOST, sizeof config.brokerHost);
  config.brokerPorta = MQTT_PORTA;
  strlcpy(config.brokerUsuario, MQTT_USUARIO, sizeof config.brokerUsuario);
  strlcpy(config.brokerSenha, MQTT_SENHA, sizeof config.brokerSenha);
}

// Le o /config.json. Se nao existir (ou estiver estragado), fica a config de fabrica.
void carregarConfig() {
  configDeFabrica();
  configDoArquivo = false;
  fsOk = LittleFS.begin();  // na 1a vez a flash e formatada sozinha (leva alguns segundos)
  if (!fsOk) {
    Serial.println("[ERRO] LittleFS nao montou: usando segredos.h");
  } else if (!LittleFS.exists(ARQUIVO_CONFIG)) {
    Serial.println("[CONFIG] sem /config.json: usando segredos.h (configuracao de fabrica)");
  } else {
    File arquivo = LittleFS.open(ARQUIVO_CONFIG, "r");
    JsonDocument doc;
    DeserializationError erro = deserializeJson(doc, arquivo);
    arquivo.close();
    if (erro) {
      Serial.printf("[ERRO] /config.json invalido (%s): usando segredos.h\n", erro.c_str());
    } else {
      memset(&config, 0, sizeof config);
      for (JsonObject r : doc["redes"].as<JsonArray>()) {
        const char* ssid = r["ssid"] | "";
        if (!*ssid || config.totalRedes >= MAX_REDES) continue;
        Rede& nova = config.redes[config.totalRedes++];
        strlcpy(nova.ssid, ssid, sizeof nova.ssid);
        strlcpy(nova.senha, r["senha"] | "", sizeof nova.senha);
      }
      JsonObject b = doc["broker"];
      strlcpy(config.brokerHost, b["host"] | MQTT_HOST, sizeof config.brokerHost);
      config.brokerPorta = b["porta"] | MQTT_PORTA;
      strlcpy(config.brokerUsuario, b["usuario"] | "", sizeof config.brokerUsuario);
      strlcpy(config.brokerSenha, b["senha"] | "", sizeof config.brokerSenha);
      configDoArquivo = true;
      Serial.printf("[CONFIG] /config.json: %d rede(s), broker %s:%u\n",
                    config.totalRedes, config.brokerHost, config.brokerPorta);
    }
  }
  redeConfigurada = config.totalRedes > 0;
  if (!configDoArquivo && strcmp(config.brokerHost, "SEU_DOMINIO") == 0)
    Serial.println("[ERRO] segredos.h ainda tem o broker de exemplo (SEU_DOMINIO): preencha o dominio");
}

// Grava o struct no /config.json. O LittleFS foi feito para flash: se a energia cair no
// meio da gravacao, fica o arquivo antigo inteiro, nunca um pela metade.
bool salvarConfig() {
  if (!fsOk) { Serial.println("[ERRO] sem LittleFS: nao da para salvar"); return false; }
  JsonDocument doc;
  JsonArray redes = doc["redes"].to<JsonArray>();
  for (int i = 0; i < config.totalRedes; i++) {
    JsonObject r = redes.add<JsonObject>();
    r["ssid"] = config.redes[i].ssid;
    r["senha"] = config.redes[i].senha;
  }
  JsonObject b = doc["broker"].to<JsonObject>();
  b["host"] = config.brokerHost;
  b["porta"] = config.brokerPorta;
  b["usuario"] = config.brokerUsuario;
  b["senha"] = config.brokerSenha;

  File arquivo = LittleFS.open(ARQUIVO_CONFIG, "w");
  if (!arquivo) { Serial.println("[ERRO] nao abriu /config.json para gravar"); return false; }
  size_t gravados = serializeJson(doc, arquivo);
  arquivo.close();
  if (gravados == 0) { Serial.println("[ERRO] falha ao gravar /config.json"); return false; }
  configDoArquivo = true;
  Serial.printf("[CONFIG] salvo em /config.json (%u bytes)\n", (unsigned)gravados);
  return true;
}

int acharRede(const char* ssid) {
  for (int i = 0; i < config.totalRedes; i++)
    if (strcmp(config.redes[i].ssid, ssid) == 0) return i;
  return -1;
}

// Tira a rede da posicao i e puxa as seguintes uma casa para tras.
void tirarDaLista(int i) {
  for (int j = i; j < config.totalRedes - 1; j++) config.redes[j] = config.redes[j + 1];
  config.totalRedes--;
}

// As regras ficam separadas para o Monitor Serial e o portal usarem as MESMAS.
// Devolvem nullptr se estiver tudo certo, ou a mensagem de erro para o usuario.
const char* validarRede(const char* ssid, const char* senha) {
  size_t tamNome = strlen(ssid), tamSenha = strlen(senha);
  if (tamNome < 1 || tamNome > 32) return "O nome da rede precisa ter de 1 a 32 caracteres.";
  // Regra do WPA2: 8 a 63 caracteres (ou 64 em hexadecimal). Vazia = rede aberta.
  if (tamSenha != 0 && (tamSenha < 8 || tamSenha > 64))
    return "A senha do Wi-Fi precisa ter de 8 a 64 caracteres (ou ficar vazia, se a rede for aberta).";
  return nullptr;
}

const char* validarBroker(const char* host, int porta) {
  size_t tamHost = strlen(host);
  if (tamHost < 1 || tamHost > 64) return "O endereço do servidor precisa ter de 1 a 64 caracteres.";
  if (porta < 1 || porta > 65535) return "A porta precisa ser um número de 1 a 65535.";
  return nullptr;
}

// Adiciona (ou atualiza a senha de) uma rede. A lista fica da mais antiga para a mais
// recente: com a lista cheia, a mais antiga sai. O portal tambem chama esta funcao.
bool adicionarRede(const char* ssid, const char* senha) {
  const char* erro = validarRede(ssid, senha);
  if (erro) { Serial.printf("[ERRO] %s\n", erro); return false; }
  int existente = acharRede(ssid);
  if (existente >= 0) tirarDaLista(existente);  // volta no fim da lista, como a mais recente
  else if (config.totalRedes == MAX_REDES) {
    Serial.printf("[CONFIG] lista cheia: esquecendo \"%s\", a mais antiga\n", config.redes[0].ssid);
    tirarDaLista(0);
  }
  Rede& nova = config.redes[config.totalRedes++];
  strlcpy(nova.ssid, ssid, sizeof nova.ssid);
  strlcpy(nova.senha, senha, sizeof nova.senha);
  redeConfigurada = true;
  buscarAgora = true;  // sem Wi-Fi? procura de novo ja, ja pode ser esta
  Serial.printf("[CONFIG] rede \"%s\" %s\n", ssid, existente >= 0 ? "atualizada" : "adicionada");
  return salvarConfig();
}

bool esquecerRede(const char* ssid) {
  int i = acharRede(ssid);
  if (i < 0) { Serial.printf("[ERRO] rede \"%s\" nao esta salva\n", ssid); return false; }
  tirarDaLista(i);
  redeConfigurada = config.totalRedes > 0;
  Serial.printf("[CONFIG] rede \"%s\" esquecida\n", ssid);
  return salvarConfig();
}

bool definirBroker(const char* host, int porta, const char* usuario, const char* senha) {
  const char* erro = validarBroker(host, porta);
  if (erro) { Serial.printf("[ERRO] %s\n", erro); return false; }
  strlcpy(config.brokerHost, host, sizeof config.brokerHost);
  config.brokerPorta = porta;
  strlcpy(config.brokerUsuario, usuario, sizeof config.brokerUsuario);
  strlcpy(config.brokerSenha, senha, sizeof config.brokerSenha);
  return salvarConfig();
}

// Mostra a config sem revelar senhas: so o tamanho delas.
void listarConfig() {
  Serial.printf("[CONFIG] ID deste dispenser: %s (use no DEVICE_ID do .env)\n", idDispositivo.c_str());
  Serial.printf("[CONFIG] origem: %s\n", configDoArquivo ? "/config.json" : "segredos.h (de fabrica)");
  Serial.printf("[CONFIG] %d de %d rede(s):\n", config.totalRedes, MAX_REDES);
  for (int i = 0; i < config.totalRedes; i++)
    Serial.printf("  %d. \"%s\"  (senha: %u caracteres)\n", i + 1, config.redes[i].ssid,
                  (unsigned)strlen(config.redes[i].senha));
  Serial.printf("[CONFIG] broker: %s:%u (%s)  login: %s  (senha: %u caracteres)\n", config.brokerHost,
                config.brokerPorta, config.brokerPorta == PORTA_TLS ? "TLS" : "sem criptografia",
                config.brokerUsuario[0] ? config.brokerUsuario : "(sem login)",
                (unsigned)strlen(config.brokerSenha));  // o tamanho ajuda a achar senha errada
}

// ---- Comandos pelo Monitor Serial ----
// Servem para testar a ETAPA 2 agora; depois, para consertar a placa sem regravar o codigo.
// Os campos sao separados por ";" porque nome de rede pode ter espaco.
void ajudaSerial() {
  Serial.println("Comandos:");
  Serial.println("  listar                          mostra redes e broker");
  Serial.println("  rede;NOME;SENHA                 adiciona ou atualiza uma rede (SENHA vazia = aberta)");
  Serial.println("  esquecer;NOME                   apaga uma rede");
  Serial.println("  broker;HOST;PORTA[;USUARIO;SENHA]  porta 8883 = TLS (use o dominio, nao o IP)");
  Serial.println("  fabrica                         apaga /config.json e volta ao segredos.h");
  Serial.println("  reiniciar");
}

// Quebra "a;b;c" em partes, trocando cada ";" por fim de texto. Campo vazio continua contando.
int dividir(char* texto, char* partes[], int maximo) {
  int n = 0;
  partes[n++] = texto;
  for (char* p = texto; *p && n < maximo; p++)
    if (*p == ';') { *p = '\0'; partes[n++] = p + 1; }
  return n;
}

void executarComando(char* linha) {
  char* p[5];
  int n = dividir(linha, p, 5);
  if (strcmp(p[0], "ajuda") == 0) ajudaSerial();
  else if (strcmp(p[0], "listar") == 0) listarConfig();
  else if (strcmp(p[0], "rede") == 0 && n >= 2) adicionarRede(p[1], n >= 3 ? p[2] : "");
  else if (strcmp(p[0], "esquecer") == 0 && n >= 2) esquecerRede(p[1]);
  else if (strcmp(p[0], "broker") == 0 && n >= 3) {
    if (definirBroker(p[1], atoi(p[2]), n >= 4 ? p[3] : "", n >= 5 ? p[4] : ""))
      Serial.println("[CONFIG] o broker novo vale apos \"reiniciar\"");
  } else if (strcmp(p[0], "fabrica") == 0) {
    if (fsOk) LittleFS.remove(ARQUIVO_CONFIG);
    Serial.println("[CONFIG] /config.json apagado. Reiniciando...");
    delay(100);
    ESP.restart();  // reinicio por software: nao conta como duplo reset
  } else if (strcmp(p[0], "reiniciar") == 0) ESP.restart();
  else Serial.println("[ERRO] comando desconhecido ou incompleto. Digite \"ajuda\"");
}

// Junta os caracteres que chegam ate o Enter, sem travar o loop esperando.
void lerSerial() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c != '\n') {
      if (tamanhoLinha < sizeof linhaSerial - 1) linhaSerial[tamanhoLinha++] = c;
      continue;
    }
    linhaSerial[tamanhoLinha] = '\0';
    tamanhoLinha = 0;
    if (linhaSerial[0]) executarComando(linhaSerial);
  }
}

// O numero do chip e diferente em cada ESP8266: serve de "numero de serie". Com um broker na
// nuvem, varios dispensers dividem o mesmo servidor; um ID fixo ("disp01") faria um receber os
// alarmes do outro. O mesmo sufixo aparece no nome da rede do modo config, para o usuario achar.
void iniciarIdentidade() {
  char sufixo[7];
  snprintf(sufixo, sizeof sufixo, "%06x", (unsigned)ESP.getChipId());
  nomeRedeConfig = String("Dispenser-") + sufixo;
  idDispositivo = String("disp-") + sufixo;
}

// ---- Portal de configuracao (ETAPA 3) ----

// O nome de uma rede pode ter < > " & ... Sem "escapar", um vizinho que chamasse a rede
// de <script>...</script> rodaria codigo na pagina do seu celular (ataque XSS).
String escaparHtml(const String& texto) {
  String r;
  r.reserve(texto.length() + 8);
  for (unsigned int i = 0; i < texto.length(); i++) {
    char c = texto[i];
    switch (c) {
      case '&':  r += "&amp;";  break;
      case '<':  r += "&lt;";   break;
      case '>':  r += "&gt;";   break;
      case '"':  r += "&quot;"; break;
      case '\'': r += "&#39;";  break;
      default:   r += c;
    }
  }
  return r;
}

const char* forcaSinal(int32_t rssi) {
  return rssi > -60 ? "sinal forte" : rssi > -75 ? "sinal médio" : "sinal fraco";
}

// Procura as redes ao alcance para mostrar na pagina. Aqui o scan pode travar ~2 s: e feito
// antes de ligar o ponto de acesso, quando ainda nao ha ninguem conectado.
void procurarRedesVisiveis() {
  totalVistas = 0;
  int achadas = WiFi.scanNetworks();
  for (int i = 0; i < achadas; i++) {
    String nome = WiFi.SSID(i);
    int32_t sinal = WiFi.RSSI(i);
    if (nome.isEmpty()) continue;  // rede oculta: o usuario pode digitar o nome
    int j = 0;
    while (j < totalVistas && vistas[j] != nome) j++;
    if (j < totalVistas) {         // mesmo nome (roteador + repetidor): fica o melhor sinal
      if (sinal > vistasSinal[j]) vistasSinal[j] = sinal;
    } else if (totalVistas < MAX_VISTAS) {
      vistas[totalVistas] = nome;
      vistasSinal[totalVistas++] = sinal;
    }
  }
  WiFi.scanDelete();
  // Ordena do sinal mais forte para o mais fraco (ordenacao por insercao: lista pequena).
  for (int i = 1; i < totalVistas; i++) {
    for (int j = i; j > 0 && vistasSinal[j] > vistasSinal[j - 1]; j--) {
      String nome = vistas[j]; vistas[j] = vistas[j - 1]; vistas[j - 1] = nome;
      int32_t sinal = vistasSinal[j]; vistasSinal[j] = vistasSinal[j - 1]; vistasSinal[j - 1] = sinal;
    }
  }
  Serial.printf("[CONFIG] %d rede(s) ao alcance para mostrar na pagina\n", totalVistas);
}

// O CSS fica na flash (PROGMEM), nao na RAM, que no ESP8266 e pouca.
static const char ESTILO[] PROGMEM = R"(
*{box-sizing:border-box}body{margin:0;font-family:system-ui,sans-serif;background:#f2f4f7;color:#1d2430}
main{max-width:420px;margin:0 auto;padding:20px}h1{font-size:1.4em;margin:0 0 4px}h2{font-size:1.1em;margin:28px 0 8px}
.id{color:#667;margin:0 0 20px}label{display:block;font-weight:600;margin:16px 0 6px}
input{width:100%;padding:12px;font-size:1em;border:1px solid #c5ccd6;border-radius:8px}
.ver{font-weight:normal}.ver input{width:auto;margin-right:6px}
.redes button{display:flex;justify-content:space-between;width:100%;margin:6px 0;padding:12px;
background:#fff;border:1px solid #c5ccd6;border-radius:8px;font-size:1em;text-align:left}
.redes small{color:#667}button,.botao{cursor:pointer}
.principal{width:100%;margin-top:24px;padding:14px;font-size:1.1em;font-weight:600;color:#fff;
background:#0f766e;border:0;border-radius:12px}
.endereco{text-align:center;font-weight:600;color:#0f766e;background:#e6f4f1;border-color:#e6f4f1}
ol{padding-left:20px}li{margin:6px 0}
.sec,.botao{display:inline-block;padding:8px 14px;background:#fff;color:#1d2430;border:1px solid #c5ccd6;
border-radius:8px;font-size:.95em;text-decoration:none}
.salva{display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid #dde}
details{margin-top:20px}summary{cursor:pointer;color:#445}.dica{color:#667}.sair{margin-top:28px}
)";

void enviarPagina(const String& corpo) {
  String p;
  p.reserve(corpo.length() + 1400);
  p += F("<!DOCTYPE html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\">"
         "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
         "<title>Configurar dispenser</title><style>");
  p += FPSTR(ESTILO);
  p += F("</style></head><body><main>");
  p += corpo;
  p += F("</main></body></html>");
  servidor.sendHeader("Cache-Control", "no-store");
  servidor.send(200, "text/html; charset=utf-8", p);
}

void paginaMensagem(const char* titulo, const String& texto, bool comVoltar) {
  String c = "<h1>";
  c += titulo;
  c += "</h1><p>";
  c += escaparHtml(texto);
  c += "</p>";
  if (comVoltar) c += F("<a class=\"botao\" href=\"/\">Voltar</a>");
  enviarPagina(c);
}

// GET / : o formulario.
void paginaInicial() {
  ultimaAtividade = millis();
  String c;
  c.reserve(3500);
  c += F("<h1>Configurar dispenser</h1><p class=\"id\">ID: ");
  c += escaparHtml(idDispositivo);
  c += F("</p><form method=\"post\" action=\"/salvar\">"
         "<label for=\"ssid\">Rede Wi-Fi (2,4 GHz)</label>"
         "<input id=\"ssid\" name=\"ssid\" maxlength=\"32\" autocomplete=\"off\" "
         "autocapitalize=\"none\" placeholder=\"Toque numa rede abaixo ou digite\">");
  if (totalVistas == 0) c += F("<p class=\"dica\">Nenhuma rede encontrada. Digite o nome.</p>");
  c += F("<div class=\"redes\">");
  for (int i = 0; i < totalVistas; i++) {
    String nome = escaparHtml(vistas[i]);
    c += F("<button type=\"button\" onclick=\"escolher(this)\" data-s=\"");
    c += nome;
    c += F("\"><span>");
    c += nome;
    c += F("</span><small>");
    c += forcaSinal(vistasSinal[i]);
    c += F("</small></button>");
  }
  c += F("</div><label for=\"senha\">Senha do Wi-Fi</label>"
         "<input id=\"senha\" name=\"senha\" type=\"password\" maxlength=\"64\">"
         "<label class=\"ver\"><input type=\"checkbox\" onclick=\"mostrar(this)\">mostrar senha</label>"
         "<details><summary>Avançado: servidor MQTT (broker)</summary>"
         "<p class=\"dica\">Porta 8883 = conexão segura (TLS). Nela, use o nome do servidor "
         "(ex.: meu.duckdns.org), não o IP: é o nome que o certificado confirma.</p>"
         "<label for=\"host\">Endereço</label><input id=\"host\" name=\"host\" maxlength=\"64\" value=\"");
  c += escaparHtml(config.brokerHost);
  c += F("\"><label for=\"porta\">Porta</label>"
         "<input id=\"porta\" name=\"porta\" type=\"number\" min=\"1\" max=\"65535\" value=\"");
  c += String(config.brokerPorta);
  c += F("\"><label for=\"busuario\">Usuário (vazio = sem login)</label>"
         "<input id=\"busuario\" name=\"busuario\" maxlength=\"32\" autocapitalize=\"none\" value=\"");
  c += escaparHtml(config.brokerUsuario);
  c += F("\"><label for=\"bsenha\">Senha (vazio = manter a atual)</label>"
         "<input id=\"bsenha\" name=\"bsenha\" type=\"password\" maxlength=\"64\"></details>"
         "<button class=\"principal\">Salvar e conectar</button></form>"
         "<h2>Redes salvas</h2>");
  if (config.totalRedes == 0) c += F("<p class=\"dica\">Nenhuma ainda.</p>");
  for (int i = 0; i < config.totalRedes; i++) {
    String nome = escaparHtml(config.redes[i].ssid);
    c += F("<form method=\"post\" action=\"/esquecer\" class=\"salva\"><span>");
    c += nome;
    c += F("</span><input type=\"hidden\" name=\"ssid\" value=\"");
    c += nome;
    c += F("\"><button class=\"sec\">Esquecer</button></form>");
  }
  c += F("<form method=\"post\" action=\"/sair\" class=\"sair\"><button class=\"sec\">Sair sem salvar</button></form>"
         "<script>"
         "function escolher(b){document.getElementById('ssid').value=b.dataset.s;"
         "document.getElementById('senha').focus()}"
         "function mostrar(c){document.getElementById('senha').type=c.checked?'text':'password'}"
         "</script>");
  enviarPagina(c);
}

// POST /salvar : valida TUDO antes de mudar qualquer coisa (nada de salvar pela metade).
void salvarPortal() {
  ultimaAtividade = millis();
  String ssid = servidor.arg("ssid");
  String senha = servidor.arg("senha");
  String host = servidor.arg("host");
  host.trim();
  int porta = servidor.arg("porta").toInt();
  String usuario = servidor.arg("busuario");
  String bsenha = servidor.arg("bsenha");

  const char* erro = nullptr;
  if (ssid.length()) erro = validarRede(ssid.c_str(), senha.c_str());
  else if (config.totalRedes == 0) erro = "Escolha uma rede Wi-Fi.";
  if (!erro && host.length()) erro = validarBroker(host.c_str(), porta);
  if (erro) {
    paginaMensagem("Não foi possível salvar", erro, true);
    return;
  }

  if (host.length()) {
    // Senha do broker vazia = manter a atual (o campo nunca mostra a senha salva).
    // Copia antes: definirBroker() escreve em config.brokerSenha.
    char senhaBroker[sizeof config.brokerSenha];
    strlcpy(senhaBroker, !usuario.length() ? "" : bsenha.length() ? bsenha.c_str() : config.brokerSenha,
            sizeof senhaBroker);
    definirBroker(host.c_str(), porta, usuario.c_str(), senhaBroker);
  }
  if (ssid.length()) adicionarRede(ssid.c_str(), senha.c_str());

  String texto = ssid.length()
    ? "O dispenser vai reiniciar e conectar em \"" + ssid + "\". Pode desconectar o celular desta rede."
    : String("O dispenser vai reiniciar com as novas configurações.");
  String c = "<h1>Salvo!</h1><p>" + escaparHtml(texto) + "</p>";
  // Com o broker na nuvem (porta TLS, nome de dominio), o app mora no mesmo endereco.
  // Esta pagina abre na janela de "login na rede" do celular: ela nao abre links fora,
  // fica presa a rede da placa (sem internet) e fecha quando a placa reinicia.
  // Link nao funciona aqui: o jeito certo e copiar o endereco e abrir no navegador depois.
  if (config.brokerPorta == PORTA_TLS && config.brokerHost[0]) {
    String app = "https://" + escaparHtml(config.brokerHost);
    c += F("<h2>Próximo passo: entrar no app</h2><ol>"
           "<li>Toque em <b>Copiar endereço</b>.</li>"
           "<li>Espere o celular voltar para a internet (Wi-Fi de casa ou 4G). Esta janela fecha sozinha.</li>"
           "<li>Abra o navegador (Chrome ou Safari), cole o endereço e entre com o seu usuário e senha.</li>"
           "</ol><input id=\"app\" class=\"endereco\" readonly value=\"");
    c += app;
    c += F("\"><button type=\"button\" class=\"principal\" onclick=\"copiar(this)\">Copiar endereço</button>"
           "<p class=\"dica\">Dica: no navegador, use \"Adicionar à tela inicial\" para não precisar do endereço de novo.</p>"
           "<script>function copiar(b){var i=document.getElementById('app'),ok=false;"
           "i.focus();i.select();i.setSelectionRange(0,i.value.length);"
           "try{ok=document.execCommand('copy')}catch(e){}"
           "b.textContent=ok?'Copiado!':'Toque e segure o endereço para copiar'}</script>");
  }
  enviarPagina(c);
  reiniciarEm = millis() + 3000;  // da tempo da resposta chegar ao celular antes de reiniciar
}

// POST /esquecer : apaga uma rede salva e volta ao formulario.
void esquecerPortal() {
  ultimaAtividade = millis();
  esquecerRede(servidor.arg("ssid").c_str());
  servidor.sendHeader("Location", "/");
  servidor.send(303, "text/plain", "");
}

// POST /sair : reinicia sem mudar nada.
void sairPortal() {
  paginaMensagem("Saindo", "O dispenser vai reiniciar e voltar ao normal.", false);
  reiniciarEm = millis() + 2000;
}

// Qualquer outro endereco (inclusive os testes de "tem internet?" que Android, iPhone e
// Windows fazem ao conectar) e mandado para a pagina: e isso que faz o portal abrir sozinho.
void redirecionar() {
  servidor.sendHeader("Location", String("http://") + IP_PORTAL.toString() + "/");
  servidor.send(302, "text/plain", "");
}

// ---- Modo configuracao ----
void iniciarModoConfig() {
  modo = MODO_CONFIG;
  pararToque();
  if (mqtt.connected()) mqtt.disconnect();
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  procurarRedesVisiveis();

  WiFi.mode(WIFI_AP);
  WiFi.softAPConfig(IP_PORTAL, IP_PORTAL, IPAddress(255, 255, 255, 0));
  WiFi.softAP(nomeRedeConfig);  // sem senha: qualquer um perto pode configurar (ver README)
  dns.start(53, "*", IP_PORTAL);  // "*" = responde qualquer nome de site com o IP da placa

  servidor.on("/", HTTP_GET, paginaInicial);
  servidor.on("/salvar", HTTP_POST, salvarPortal);
  servidor.on("/esquecer", HTTP_POST, esquecerPortal);
  servidor.on("/sair", HTTP_POST, sairPortal);
  servidor.onNotFound(redirecionar);
  servidor.begin();
  ultimaAtividade = millis();

  Serial.printf("[CONFIG] modo configuracao: conecte o celular na rede \"%s\" (sem senha)\n",
                nomeRedeConfig.c_str());
  Serial.printf("[CONFIG] se a pagina nao abrir sozinha, acesse http://%s\n", IP_PORTAL.toString().c_str());
}

void loopConfig() {
  dns.processNextRequest();
  servidor.handleClient();
  digitalWrite(PIN_LED, (millis() / 1000) % 2 ? HIGH : LOW);  // pisca devagar: "em configuracao"

  if (reiniciarEm && (long)(millis() - reiniciarEm) >= 0) {
    Serial.println("[CONFIG] reiniciando...");
    ESP.restart();  // reinicio por software: volta no modo normal, com a config nova
  }
  // Ninguem mexeu na pagina por TEMPO_CONFIG: volta ao normal. Um dispenser de remedio nao
  // pode ficar preso no modo config (e sem alarmes) porque alguem apertou reset 2x sem querer.
  if (!reiniciarEm && millis() - ultimaAtividade > TEMPO_CONFIG) {
    Serial.println("[CONFIG] 5 min sem uso: voltando ao modo normal");
    ESP.restart();
  }
  verificarLcd();
  atualizarTela();
}

// ---- Modo normal ----
void iniciarModoNormal() {
  modo = MODO_NORMAL;
  String base = String("dispenser/") + idDispositivo + "/";
  tOnline = base + "online";
  tStatus = base + "status";
  tEvento = base + "evento";
  tComando = base + "comando";

  WiFi.mode(WIFI_STA);  // a busca de rede comeca sozinha no primeiro loop (verificarWifi)
  usarTls = config.brokerPorta == PORTA_TLS;
  if (usarTls) {
    raizes = new BearSSL::X509List(RAIZ_ISRG_X1);
    raizes->append(RAIZ_ISRG_X2);
    raizes->append(RAIZ_LE_YE);
    redeSegura.setTrustAnchors(raizes);
    // O "aperto de mao" do TLS faz contas pesadas: no ESP8266 leva 1 a 2 s. 1 s seria pouco.
    redeSegura.setTimeout(5000);
    configTime(0, 0, "pool.ntp.org", "time.google.com");  // UTC: o fuso nao importa aqui
    mqtt.setClient(redeSegura);
  } else {
    redeComum.setTimeout(1000);  // broker fora do ar não pode travar a caixa
    mqtt.setClient(redeComum);
  }
  mqtt.setServer(config.brokerHost, config.brokerPorta);
  mqtt.setSocketTimeout(2);  // padrao 15 s: um broker travado pararia som, LED e sensor
  mqtt.setCallback(aoReceber);
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println();
  Serial.println("=== Caixa de remedios v6 ===");
  Serial.printf("Motivo do ultimo reinicio: %s\n", ESP.getResetReason().c_str());
  bool duploReset = detectarDuploReset();  // o quanto antes: a janela conta a partir do boot

  pinMode(PIN_SENSOR, INPUT);
  pinMode(PIN_LED, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_LED, LOW);
  noTone(PIN_BUZZER);
  Wire.begin(PIN_SDA, PIN_SCL);
  iniciarLcd();

  tampaAberta = leituraAnterior = digitalRead(PIN_SENSOR) == HIGH;
  abertaDesde = millis();

  // Sem isto o ESP8266 grava a ultima rede na flash por conta propria e reconecta
  // nela sozinho no boot, passando por cima da nossa lista de redes.
  WiFi.persistent(false);
  carregarConfig();
  iniciarIdentidade();
  Serial.printf("ID deste dispenser: %s\n", idDispositivo.c_str());

  // Duplo reset, ou nenhuma rede salva (dispenser novo, recem-tirado da caixa): configurar.
  if (duploReset) iniciarModoConfig();
  else if (!redeConfigurada) {
    Serial.println("[CONFIG] nenhuma rede salva");
    iniciarModoConfig();
  } else iniciarModoNormal();
}

void loopNormal() {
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

void loop() {
  fecharJanelaReset();
  lerSerial();
  if (modo == MODO_CONFIG) loopConfig();
  else loopNormal();
}
