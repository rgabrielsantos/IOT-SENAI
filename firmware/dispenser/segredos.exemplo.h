// Copie este arquivo para "segredos.h" (na mesma pasta) e preencha.
// O segredos.h fica fora do Git: nunca coloque senhas reais neste arquivo de exemplo.
// Isto e so a configuracao "de fabrica": depois, o usuario muda tudo pelo portal do celular.
#define WIFI_NOME  "NOME_DA_REDE"   // somente rede 2,4 GHz
#define WIFI_SENHA "SENHA_DA_REDE"
#define MQTT_HOST  "192.168.0.10"   // IP do computador que roda "npm run broker"

// Opcionais. Sem eles: porta 1883, sem criptografia e sem login (o broker local).
// Broker na nuvem: porta 8883 liga o TLS. Use o DOMINIO no MQTT_HOST (ex.: "meu.duckdns.org"),
// nao o IP, porque e o nome que o certificado confirma.
// #define MQTT_PORTA   8883
// #define MQTT_USUARIO "dispenser"
// #define MQTT_SENHA   "senha"
