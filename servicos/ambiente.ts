// Configuração dos serviços em Node (central, WhatsApp e simulador).
// Lê o .env, o mesmo arquivo que o Vite lê para a interface. Uma variável já definida no
// terminal (ex.: WHATSAPP_SIMULADO=1 npm run whatsapp) vale mais que a do arquivo.
import { existsSync } from 'node:fs';
import type { Login } from '../src/transporte';

if (existsSync('.env')) process.loadEnvFile('.env');

/** Usuário e senha do broker. Vazios = broker local (npm run broker), que não pede login. */
export const loginBroker = (): Login => ({
  username: process.env.MQTT_USUARIO || undefined,
  password: process.env.MQTT_SENHA || undefined,
});
