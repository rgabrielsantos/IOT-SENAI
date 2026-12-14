# Dispenser de remédios (app em TypeScript + caixa com ESP8266)

Protótipo acadêmico. **Não usar com remédios ou pacientes reais.**

## Rodar

    npm install
    npm run dev        # modo demonstração (sem broker, sem hardware)

O `node_modules` não vai para o Git: depois de um `git pull`, rode `npm install` de novo.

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
   O padrão é o broker na nuvem: preencha o domínio (`MQTT_HOST`) e a senha do usuário `dispenser`.
   Deixe o Wi-Fi vazio: a caixa nova abre o portal e quem instala escolhe a rede pelo celular.
   O `certificados.h` precisa estar na mesma pasta (se levar o código para outra IDE, copie os três arquivos).
4. No boot a placa mostra o ID dela (`ID deste dispenser: disp-a1b2c3`, vindo do número do chip).
   Coloque esse ID em `DEVICE_ID` e `VITE_DEVICE_ID` no `.env`. O simulador (`npm run dispositivo`)
   usa `disp01`: não rode os dois com o mesmo ID.
5. Abra o Monitor Serial em 115200. A placa mostra `[OK]`/`[ERRO]` para Wi-Fi e MQTT e,
   a cada 10 s, uma linha `[estado]` com a leitura do sensor. Digite `ajuda` no Monitor
   Serial para ver os comandos (listar, trocar rede, broker...).

## Configurar a rede pelo celular

O `segredos.h` é só a configuração "de fábrica" (o comando `fabrica` no Monitor Serial volta para ela).
Com o broker na nuvem preenchido nele, a caixa nova só precisa do Wi-Fi. O usuário configura pelo celular:

1. A caixa entra no **modo configuração** (LCD "Modo config", LED piscando devagar) quando:
   - o botão de reset é apertado **duas vezes em até 3 s**;
   - não há nenhuma rede salva;
   - desde que foi ligada, tentou 3 vezes e não conectou (rede fora do alcance ou senha errada).
2. No celular, conecte na rede `Dispenser-xxxxxx` mostrada no LCD (sem senha). A página abre
   sozinha; se não abrir, acesse `http://192.168.4.1`.
3. Escolha a rede, digite a senha e toque em **Salvar e conectar**. A caixa reinicia e conecta.
   Com o broker na nuvem, a página "Salvo!" mostra o endereço do app e o botão **Copiar endereço**.
   Ela abre na janela de "login na rede" do celular, que não abre links, fica presa à rede da caixa
   (sem internet) e fecha quando a caixa reinicia. Por isso: copie, espere a internet voltar e cole
   no navegador. Ali aparece a tela de login do app.

A caixa guarda até 5 redes (arquivo `/config.json` na flash) e conecta na de sinal mais forte.
Sem uso por 5 min, o modo configuração termina sozinho e a caixa volta ao normal.

Computador e placa precisam estar na mesma rede 2,4 GHz. Redes de escola costumam bloquear
a conexão entre aparelhos: nesse caso, use o roteador do celular. Libere a porta 1883 no firewall.
Com o broker na nuvem (abaixo), nada disso é necessário: a caixa funciona em qualquer rede com internet.

## Broker na nuvem (TLS)

Com o broker no PC, a caixa só funciona na mesma rede do computador. Com um broker na internet,
ela funciona em qualquer Wi-Fi. O projeto foi testado com Mosquitto numa máquina na nuvem
(ex.: AWS EC2) e um domínio gratuito do DuckDNS:

| Porta | Uso |
|---|---|
| 8883 | MQTT com TLS: placa, central, WhatsApp e simulador |
| 8884 | WebSocket com TLS: interface no navegador |

O certificado precisa ser do Let's Encrypt (`certbot`), porque são as raízes dele que a placa
conhece (`certificados.h`). Configuração do Mosquitto usada (`/etc/mosquitto/conf.d/dispenser.conf`):

    allow_anonymous false
    password_file /etc/mosquitto/senhas
    acl_file /etc/mosquitto/acl

    listener 8883
    certfile /etc/mosquitto/certs/fullchain.pem
    keyfile /etc/mosquitto/certs/privkey.pem

    listener 8884
    protocol websockets
    certfile /etc/mosquitto/certs/fullchain.pem
    keyfile /etc/mosquitto/certs/privkey.pem

Cada parte tem o seu usuário (`mosquitto_passwd`), e a ACL dá a cada um só o que o papel precisa
(veja "Permissões por papel (ACL)" abaixo):

- `dispenser`: a placa. Pelo portal do celular, em **Avançado**: endereço = o **domínio** (não o IP,
  é o nome que o certificado confirma), porta `8883`, usuário e senha. Pela Serial:
  `broker;meu-dominio.duckdns.org;8883;dispenser;SENHA`.
- `central`: a central, o serviço de WhatsApp e o simulador, no `.env`:
  `MQTT_URL=mqtts://meu-dominio.duckdns.org:8883`, `MQTT_USUARIO` e `MQTT_SENHA`.
- Uma conta para cada pessoa que usa o app (ex.: `maria`): é o usuário e a senha da **tela de login**.
  Veja "Contas do app" abaixo. O `.env` da interface só tem `VITE_MQTT_URL=wss://meu-dominio.duckdns.org:8884`
  e `VITE_DEVICE_ID`: a página não leva senha nenhuma.

Na porta 8883 a placa acerta o relógio pela internet (NTP) e confere o certificado antes de
mandar a senha. Se falhar, o Monitor Serial mostra `[ERRO] TLS: ...` com o motivo. O aperto de
mão do TLS leva de 1 a 2 s no ESP8266; com "CPU Frequency: 160 MHz" (menu Ferramentas) fica mais rápido.

O `npm run build` ignora o `.env` de propósito: o `dist/` vai para o Git e não pode levar a senha.
Para usar a interface com o broker, rode `npm run dev`.

## Central e WhatsApp na nuvem (EC2)

Com a central e o WhatsApp no servidor, o PC pode ficar desligado: alarmes, doses perdidas e
avisos continuam. O PC (ou qualquer um com o `npm run dev`) só é preciso para abrir a interface.
Testado numa AWS EC2 t3.micro com Ubuntu, a mesma máquina do Mosquitto. Os serviços ficam em
`deploy/*.service` (systemd): ligam sozinhos no boot e reiniciam se caírem.

**1. Preparar a máquina** (memória extra para o Chrome do WhatsApp, Node.js e Git):

    sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
    echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
    sudo apt-get update && sudo apt-get install -y nodejs npm git
    node -v    # precisa ser 22 ou mais novo

**2. Baixar o projeto e o Chrome:**

    cd ~ && git clone https://github.com/rgabrielsantos/IOT-SENAI.git && cd IOT-SENAI
    npm ci
    npx puppeteer browsers install chrome
    sudo npx puppeteer browsers install chrome --install-deps --path /tmp/chrome-deps && sudo rm -rf /tmp/chrome-deps

O último comando só instala as bibliotecas do sistema que o Chrome usa. Para conferir:
`ldd ~/.cache/puppeteer/chrome/linux-*/chrome-linux64/chrome | grep "not found"` não deve mostrar nada.

**3. Configurar** o `.env` do servidor (`nano .env`) só com a parte dos serviços, e proteger o arquivo:

    MQTT_URL=mqtts://SEU_DOMINIO:8883
    DEVICE_ID=disp-xxxxxx
    MQTT_USUARIO=central
    MQTT_SENHA=...

    chmod 600 .env

**4. Trocar a central de lugar.** Nunca rode duas centrais juntas: a caixa receberia alarmes
dobrados e o WhatsApp mandaria tudo duas vezes. Desligue a central e o WhatsApp do PC, depois
traga o estado atual (a central publica o estado retido no broker) e ligue a central no servidor:

    mkdir -p dados && read -rsp "Senha do central: " SC; echo
    mosquitto_sub -h SEU_DOMINIO -p 8883 --capath /etc/ssl/certs -u central -P "$SC" \
      -t dispenser/disp-xxxxxx/estado -C 1 -W 10 > dados/estado-disp-xxxxxx.json; unset SC
    sudo cp deploy/*.service /etc/systemd/system/ && sudo systemctl daemon-reload
    sudo systemctl enable --now dispenser-central
    journalctl -u dispenser-central -n 20 --no-pager

**5. WhatsApp:** o primeiro login é no terminal, para escanear o QR code (vira mais um "aparelho
conectado" no celular que envia os avisos). Quando aparecer `[OK] WhatsApp conectado`, Ctrl+C e:

    WHATSAPP_SEM_SANDBOX=1 TZ=America/Bahia npm run whatsapp
    sudo systemctl enable --now dispenser-whatsapp

**Atualizar** depois de um merge na `main`:

    cd ~/IOT-SENAI && git pull && npm ci && sudo systemctl restart dispenser-central dispenser-whatsapp
    npm run build:servidor && sudo cp -r dist-servidor/. /var/www/dispenser/   # se a interface estiver no servidor

Os serviços rodam com `TZ=America/Bahia`: a central calcula os horários pelo relógio local, e o
servidor fica em UTC. Em outro fuso, troque nas duas `.service`.

## Interface no celular (nginx)

O mesmo servidor entrega a interface em `https://SEU_DOMINIO`: abre no celular de qualquer rede,
com o PC desligado, e dá para "Adicionar à tela inicial". A página não leva senha: cada pessoa entra
na **tela de login** do app com a sua conta do broker (veja "Contas do app"). Sem login, nenhuma tela
mostra dados.

**1.** No Security Group da EC2, libere a porta **443** (HTTPS) para Anywhere.

**2.** Instale o nginx e tire o site padrão dele (ele ocupa a porta 80, que o certbot usa para renovar o certificado):

    sudo apt-get install -y nginx
    sudo rm /etc/nginx/sites-enabled/default

**3.** Acrescente a parte da interface no `.env` do servidor e monte a página:

    printf 'VITE_MQTT_URL=wss://SEU_DOMINIO:8884\nVITE_DEVICE_ID=disp-xxxxxx\n' >> .env
    npm run build:servidor
    sudo mkdir -p /var/www/dispenser && sudo cp -r dist-servidor/. /var/www/dispenser/

**4.** Ligue o site:

    sed 's/SEU_DOMINIO/meu-dominio.duckdns.org/g' deploy/nginx-dispenser.conf | sudo tee /etc/nginx/sites-available/dispenser > /dev/null
    sudo ln -sf /etc/nginx/sites-available/dispenser /etc/nginx/sites-enabled/dispenser
    sudo nginx -t && sudo systemctl reload nginx

**5.** Faça o nginx recarregar quando o certificado for renovado, e confira a renovação:

    printf '#!/bin/sh\nsystemctl reload nginx\n' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/nginx.sh > /dev/null
    sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/nginx.sh
    sudo certbot renew --dry-run

**Atualizar a página** depois de um `git pull`: `npm run build:servidor && sudo cp -r dist-servidor/. /var/www/dispenser/`.

**Instalar no celular:** abra o endereço no Chrome (Android) e toque em *Instalar app* (ou no menu ⋮ ›
*Adicionar à tela inicial*); no iPhone, no Safari, Compartilhar › *Adicionar à Tela de Início*. O app abre
sem a barra do navegador, com o ícone da cápsula. O manifesto e os ícones ficam em `public/`. No
iPhone o app instalado guarda o login à parte do Safari: entre de novo uma vez.

### Contas do app (tela de login)

Cada pessoa tem a sua conta no Mosquitto: é o usuário e a senha da tela de login. Para criar,
rode a primeira linha **sozinha** e cole a senha (ela não aparece); depois, as outras:

    read -rsp "Senha da conta: " S; echo
    sudo mosquitto_passwd -b /etc/mosquitto/senhas maria "$S"; unset S
    U=maria; D=disp-xxxxxx   # a conta e o ID da caixa que ela pode ver
    printf '\nuser %s\ntopic read dispenser/%s/estado\ntopic read dispenser/%s/central\ntopic read dispenser/%s/resposta\ntopic write dispenser/%s/acao\n' "$U" "$D" "$D" "$D" "$D" | sudo tee -a /etc/mosquitto/acl > /dev/null
    sudo systemctl reload mosquitto

- **Trocar a senha:** as duas primeiras linhas de novo e o `reload`. Quem estava com a senha antiga
  salva volta para a tela de login, com o aviso "Sua senha mudou".
- **Remover:** `sudo mosquitto_passwd -D /etc/mosquitto/senhas maria`, apague o bloco `user maria`
  de `/etc/mosquitto/acl` e rode o `reload`.
- "Lembrar neste aparelho" guarda o login no navegador: sem marcar, ele some ao fechar a aba.
  Para **Sair**, toque no círculo com a inicial, no topo do Início.

### Permissões por papel (ACL)

O arquivo `deploy/mosquitto-acl.exemplo` é a ACL completa: a placa só publica `online`, `status` e
`evento` e só lê `comando`; a central (com o WhatsApp e o simulador) usa todos os tópicos; cada conta
do app só lê `estado`, `central` e `resposta` e só publica `acao`, e **só da sua caixa**.

    sudo cp -p /etc/mosquitto/acl /etc/mosquitto/acl.bak
    sed 's/SEU_DISPOSITIVO/disp-xxxxxx/g; s/SEU_USUARIO/maria/g' deploy/mosquitto-acl.exemplo | sudo tee /etc/mosquitto/acl > /dev/null
    sudo systemctl reload mosquitto

Para conferir que uma conta do app **não** lê o que não deve (o `wc -c` mostra só o tamanho):

    mosquitto_sub -h SEU_DOMINIO -p 8883 --capath /etc/ssl/certs -u maria -P "$S" -t dispenser/disp-xxxxxx/estado -C 1 -W 5 | wc -c   # chega
    mosquitto_sub -h SEU_DOMINIO -p 8883 --capath /etc/ssl/certs -u maria -P "$S" -t dispenser/disp-xxxxxx/status -C 1 -W 5 | wc -c   # Timed out, 0

Algo parou depois de mudar a ACL? Volte o backup: `sudo cp -p /etc/mosquitto/acl.bak /etc/mosquitto/acl` e o `reload`.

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
- No broker local, qualquer um na rede pode publicar (sem senha) e pedir envios. O serviço só manda
  textos montados por ele, valida o formato e limita a quantidade, mas não confere os números.
- Na ACL, o usuário `dispenser` é o mesmo em todas as placas: uma placa poderia publicar eventos
  no lugar de outra. E o usuário `central` serve à central, ao WhatsApp e ao simulador, com acesso
  a tudo. Separar os dois (uma conta por placa, uma para o WhatsApp) fica para depois.
- Com a central e o WhatsApp no PC, o PC desligado deixa a caixa sem alarme e ninguém é avisado.
  No servidor (seção "Central e WhatsApp na nuvem") isso acaba, mas o servidor vira o ponto único:
  se a EC2 cair, nada toca. A sessão do WhatsApp fica no servidor: quem invadir a máquina manda
  mensagens pelo número (use um chip de teste).
- O login do app é a conta do broker, e o Mosquitto não limita tentativas: use senhas longas.
  "Lembrar neste aparelho" guarda a senha no navegador: não marque em aparelho de outra pessoa.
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
