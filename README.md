# Dispenser de remédios (app em TypeScript + caixa com ESP8266)

Protótipo acadêmico. **Não usar com remédios ou pacientes reais.**

## Rodar

    npm install
    npm run dev        # modo demonstração (sem broker, sem hardware)

## Rodar com MQTT (4 terminais)

    cp .env.example .env
    npm run broker       # terminal 1
    npm run central      # terminal 2: regras, alarmes, avisos e estado
    npm run dispositivo  # terminal 3: faz o papel da caixa
    npm run dev          # terminal 4: o app

Sem o `.env`, o app volta ao modo demonstração.

## Central (tempo real)

A central é quem guarda o estado e aplica as regras. Ela manda os alarmes à caixa, marca as
doses perdidas e gera os avisos de WhatsApp **mesmo com o app fechado**. A cada mudança, publica
o estado em `dispenser/disp01/estado`. Todas as telas abertas (celular, computador, várias
abas) recebem a atualização na hora. O app só mostra o estado e pede ações (cadastrar,
lembrar agora, ligar avisos). A central confere cada pedido e responde ok ou o motivo da recusa.

- O estado fica salvo em `dados/estado-disp01.json` (fora do Git) e sobrevive a reiniciar a central.
- Com a central desligada, o app mostra uma faixa amarela, e os pedidos voltam com erro.
- No modo demonstração, a mesma central (`src/central.ts`) roda dentro do navegador.
- Cadastros feitos antes da central, que ficavam no navegador, não são importados: refaça-os no app.

## Avisos por WhatsApp (5º terminal)

    npm run whatsapp

Na primeira vez aparece um QR code no terminal: no celular que vai **enviar** os avisos, abra
WhatsApp › Aparelhos conectados › Conectar aparelho e escaneie. A sessão fica salva em
`.wwebjs_auth/` (não versionar: dá acesso à conta) só depois que o login termina
(`[OK] WhatsApp conectado`); se o terminal for fechado antes de escanear, a próxima execução
descarta essa sessão incompleta e mostra um QR novo. A aba Avisos do app mostra se o serviço
está conectado, e os acompanhantes recebem conforme a tabela "Quando avisar".

- Os textos seguem um modelo para a proprietária e outro para os acompanhantes
  (`servicos/avisos.ts`). "Hora da dose" vai só para a proprietária, quando o alarme começa.
- Privacidade: o nome do remédio é dado de saúde. Em cada acompanhante há a opção
  "Esconder o nome do remédio": ele recebe "a dose das 08:00" no lugar do nome e da dosagem.
- Para testar sem enviar nada: `WHATSAPP_SIMULADO=1 npm run whatsapp` (mostra as mensagens no terminal).
- Telefones sem `+` são tratados como do Brasil: `(71) 99999-0000` vira `5571999990000`.
- Com o serviço desligado, os avisos esperam no app (até 6 h) e saem quando ele voltar.
- Se o Chrome não abrir por causa do sandbox: `WHATSAPP_SEM_SANDBOX=1 npm run whatsapp`.
- Se o `npm install` não baixou o Chrome: `npx puppeteer browsers install chrome`.

Usa a biblioteca [whatsapp-web.js](https://wwebjs.dev), que **não é oficial**: o WhatsApp pode
bloquear o número. Use um chip de teste, não o número pessoal. O serviço envia no máximo
20 mensagens a cada 10 minutos.

## Testes e build

    npm test
    npm run build        # gera dist/index.html (arquivo único)

## Montagem (WeMos D1 R1)

| Peça | Ligar em |
|---|---|
| Sensor reed, pino DO | D6 |
| LED (com resistor, depois GND) | D3 |
| Buzzer (sinal) | D5 |
| VCC do reed e do buzzer | 3.3V |
| GND de ambos | GND |

Sensor em `HIGH` = tampa aberta.

Não alimente o módulo reed com 5 V: o DO iria a 5 V em um pino de 3,3 V.
Ímã na tampa, sensor no corpo da caixa, sem encostar um no outro (o vidro do reed é frágil).

## Gravar a placa

1. Arduino IDE: em Preferências, adicionar a URL
   `https://arduino.esp8266.com/stable/package_esp8266com_index.json` e instalar "esp8266".
2. Placa: "LOLIN(WEMOS) D1 R1". Bibliotecas: PubSubClient e ArduinoJson.
3. Copiar `firmware/dispenser/segredos.exemplo.h` para `segredos.h` (fica fora do Git), preencher e carregar `dispenser.ino`.
4. Com a placa gravada, NÃO rode `npm run dispositivo` (os dois usariam o mesmo ID).
5. Abra o Monitor Serial em 115200. A placa mostra `[OK]`/`[ERRO]` para Wi-Fi e MQTT e,
   a cada 10 s, uma linha `[estado]` com a leitura do sensor. Digite `ajuda` no Monitor
   Serial para ver os comandos (listar, trocar rede, broker...).

## Configurar a rede pelo celular

O `segredos.h` é só a configuração "de fábrica". O usuário configura pelo celular:

1. A caixa entra no **modo configuração** (LCD "Modo config", LED piscando devagar) quando:
   - o botão de reset é apertado **duas vezes em até 3 s**;
   - não há nenhuma rede salva;
   - desde que foi ligada, tentou 3 vezes e não conectou (rede fora do alcance ou senha errada).
2. No celular, conecte na rede `Dispenser-xxxxxx` mostrada no LCD (sem senha). A página abre
   sozinha; se não abrir, acesse `http://192.168.4.1`.
3. Escolha a rede, digite a senha e toque em **Salvar e conectar**. A caixa reinicia e conecta.

A caixa guarda até 5 redes (arquivo `/config.json` na flash) e conecta na de sinal mais forte.
Sem uso por 5 min, o modo configuração termina sozinho e a caixa volta ao normal.

Computador e placa precisam estar na mesma rede 2,4 GHz. Redes de escola costumam bloquear
a conexão entre aparelhos: nesse caso, use o roteador do celular. Libere a porta 1883 no firewall.

## Tópicos MQTT (`src/contrato.ts`)

| Tópico | Sentido | Conteúdo |
|---|---|---|
| `dispenser/disp01/online` | caixa → central | `1` ou `0` (retido; `0` como Last Will) |
| `dispenser/disp01/status` | caixa → central | `{"rssi":-52,"tampaAberta":false}` (retido) |
| `dispenser/disp01/evento` | caixa → central | `{"tipo":"aberta","divisoria":4,"doseId":"2026-12-08:4"}` |
| `dispenser/disp01/comando` | central → caixa | `{"tipo":"alertar","divisoria":4,"doseId":"2026-12-08:4"}` |
| `dispenser/disp01/estado` | central → app | estado completo (retido), publicado a cada mudança |
| `dispenser/disp01/central` | central → app | `1` ou `0` (retido; `0` como Last Will) |
| `dispenser/disp01/acao` | app → central | `{"id":"…","tipo":"lembrar","divisoria":2}`, `cadastrar`, `regra`, `privacidade`, `ativar_pessoa`, `adicionar_pessoa` |
| `dispenser/disp01/resposta` | central → app | `{"id":"…","erro":null}` ou `{"id":"…","erro":"A caixa está offline."}` |
| `dispenser/disp01/aviso` | central → serviço | `{"id":"perdida:2026-12-08:2","tipo":"perdida","em":1765…,"paciente":{…},"dose":{"remedio":"Losartana",…},"destinatarios":[{"nome":"Ana","telefone":"…","proprietario":false,"privado":true}]}` |
| `dispenser/disp01/whatsapp` | serviço → central | `iniciando`, `aguardando_qr`, `conectado` ou `desligado` (retido; `desligado` como Last Will) |

## Limitações

- "Dose tomada" significa "a tampa abriu durante o alarme". A caixa não sabe qual divisória
  foi usada nem se o comprimido foi ingerido. O estoque é uma estimativa.
- O LED e o buzzer não indicam a divisória; ela aparece no app.
- O alarme parte da central: com a central desligada, a caixa não toca.
- Os avisos por WhatsApp partem da central: com ela desligada, nada é enviado. "Avisou" no histórico
  mostra quem deveria receber, não a confirmação de entrega (essa aparece no terminal do serviço).
- Qualquer um na rede pode publicar no broker (sem senha) e pedir envios. O serviço só manda
  textos montados por ele, valida o formato e limita a quantidade, mas não confere os números.
- A rede do modo configuração não tem senha: quem estiver perto enquanto ela está no ar pode
  trocar a rede da caixa. Ela só existe durante a configuração (no máximo 5 min sem uso).
- As senhas de Wi-Fi ficam em texto puro na flash da placa.
- Broker local sem senha e sem TLS. O estado retido (remédios, telefones, histórico) pode ser
  lido por qualquer um na rede, e qualquer um pode mandar pedidos à central. O app valida
  o estado recebido antes de desenhar a tela, e a central valida cada pedido.
- Os remédios são cadastrados na aba Divisórias (1 a 4, as divisórias do protótipo físico; o firmware
  usa o mesmo limite), com horário e dias da semana. Nos outros dias, a central não toca e não
  cobra a dose. Dois remédios que caem no mesmo dia precisam de mais de 30 min entre os horários
  (inclusive na virada da meia-noite): a caixa só toca um alarme por vez e não sabe qual
  divisória foi aberta. Fora do modo demonstração, o cadastro fica com a central; cadastros
  salvos antes dos dias da semana viram "todos os dias".
