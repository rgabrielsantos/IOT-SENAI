import type { AvisoMsg, StatusWhatsApp } from './contrato';

export type StatusDose = 'pendente' | 'alertando' | 'tomada' | 'perdida';

export interface Divisoria {
  numero: number;
  remedio: string;
  dosagem: string;
  horario: string; // "HH:MM"
  quantidade: number;
  capacidade: number;
  dias: number[]; // dias da semana em que é tomado: 0 = domingo ... 6 = sábado
  desde?: number; // quando foi cadastrada; doses vencidas antes disso não contam como perdidas
}

export interface Pessoa {
  id: string;
  nome: string;
  papel: string;
  telefone: string;
  proprietario: boolean;
  ativo: boolean;
  privado: boolean; // acompanhante recebe "a dose das HH:MM" no lugar do nome do remédio
}

export type EventoAviso = 'lembrete' | 'tomada' | 'perdida' | 'offline';

export type Regras = Record<EventoAviso, { proprietario: boolean; parentes: boolean }>;

export interface Registro {
  tipo: 'tomada' | 'perdida' | 'estoque' | 'offline';
  titulo: string;
  detalhe: string;
  em: number; // timestamp em ms
  avisados: string[];
  dia?: string; // dia da dose ("AAAA-MM-DD"); a dose perdida é registrada já no dia seguinte
  dose?: { divisoria: number; remedio: string; dosagem: string; horario: string };
}

export interface Dispositivo {
  online: boolean;
  rssi: number; // dBm
  tampaAberta: boolean;
}

export interface Estado {
  dia: string; // "AAAA-MM-DD"
  iniciadoEm: number;
  divisorias: Divisoria[];
  doses: Record<number, StatusDose>; // por número da divisória
  pessoas: Pessoa[];
  regras: Regras;
  historico: Registro[];
  dispositivo: Dispositivo;
  saida: AvisoMsg[]; // avisos ainda não entregues ao serviço de WhatsApp
  whatsapp: StatusWhatsApp;
}
