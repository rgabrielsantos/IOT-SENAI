// Copie este arquivo para "segredos.h" (na mesma pasta) e preencha.
// O segredos.h fica fora do Git: nunca coloque senhas reais neste arquivo de exemplo.
// Isto e so a configuracao "de fabrica": depois, o usuario muda tudo pelo portal do celular.
// O comando "fabrica" no Monitor Serial apaga o que foi salvo e volta para estes valores.

// Wi-Fi de fabrica. Vazio = nenhum: a caixa nova abre o portal e o usuario escolhe a rede.
#define WIFI_NOME  ""   // somente rede 2,4 GHz
#define WIFI_SENHA ""

// Broker na nuvem (padrao): com isto preenchido, a caixa nova so precisa do Wi-Fi.
// Use o DOMINIO (ex.: "meu.duckdns.org"), nao o IP: e o nome que o certificado confirma.
#define MQTT_HOST    "SEU_DOMINIO"
#define MQTT_PORTA   8883            // 8883 = TLS (conexao criptografada)
#define MQTT_USUARIO "dispenser"
#define MQTT_SENHA   "SENHA_DO_USUARIO_DISPENSER"

// Broker local (npm run broker no PC), em vez da nuvem:
//   MQTT_HOST "192.168.0.10" (IP do PC), MQTT_PORTA 1883, MQTT_USUARIO "" e MQTT_SENHA "".
