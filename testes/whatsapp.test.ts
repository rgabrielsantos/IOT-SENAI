import { describe, expect, it } from 'vitest';
import { AVISO_VALIDADE_MS, lerAviso, lerStatusWhatsApp, type AvisoMsg, type Destinatario } from '../src/contrato';
import {
  aplicarEvento, avisoEntregue, avisosParaEnviar, definirOnline, doseId, estadoInicial, verificarPerdidas,
} from '../src/regras';
import { Despachante, normalizarTelefone, textoDoAviso, type Enviador } from '../servicos/avisos';

const as = (h: string) => new Date(`2026-12-01T${h}:00`).getTime();
const novo = () => {
  const e = estadoInicial(as('06:00'));
  e.dispositivo.online = true;
  return e;
};
type E = ReturnType<typeof novo>;
const abrir = (e: E, n: number, h: string) => aplicarEvento(e, { tipo: 'aberta', divisoria: n, doseId: doseId(e, n) }, as(h));
const tocar = (e: E, n: number, h: string) => aplicarEvento(e, { tipo: 'alertando', divisoria: n, doseId: doseId(e, n) }, as(h));
const nomes = (a: AvisoMsg | undefined) => a?.destinatarios.map((c) => c.nome);

describe('fila de avisos do app', () => {
  it('dose tomada leva os dados da dose e vai só para a proprietária', () => {
    const e = novo();
    abrir(e, 1, '07:01');
    expect(e.saida).toEqual([{
      id: 'tomada:2026-12-01:1', tipo: 'tomada', em: as('07:01'),
      paciente: { nome: 'Maria', telefone: '(71) 90000-0000' },
      dose: { remedio: 'Omeprazol', dosagem: '20 mg', divisoria: 1, horario: '07:00', quantidade: 11 },
      destinatarios: [{ nome: 'Maria', telefone: '(71) 90000-0000', proprietario: true, privado: false }],
    }]);
  });

  it('"Hora da dose" sai uma vez quando o alarme começa, só para a proprietária', () => {
    const e = novo();
    e.regras.lembrete.parentes = true; // mesmo ligado à força, parentes não recebem
    tocar(e, 2, '08:00');
    tocar(e, 2, '08:00'); // a caixa repete "alertando" a cada comando
    expect(e.saida.map((a) => a.id)).toEqual(['lembrete:2026-12-01:2']);
    expect(nomes(e.saida[0])).toEqual(['Maria']);
    expect(e.historico).toHaveLength(0); // lembrete não entra no histórico
  });

  it('"Hora da dose" pode ser desligada', () => {
    const e = novo();
    e.regras.lembrete.proprietario = false;
    tocar(e, 2, '08:00');
    expect(e.saida).toHaveLength(0);
  });

  it('dose perdida avisa todos; quem está desligado fica de fora', () => {
    const e = novo();
    e.pessoas.find((p) => p.id === 'ana')!.ativo = false;
    verificarPerdidas(e, as('07:31'));
    expect(e.saida[0]!.id).toBe('perdida:2026-12-01:1');
    expect(nomes(e.saida[0])).toEqual(['Maria', 'Carlos']);
    expect(e.historico[0]!.avisados).toEqual(['Maria', 'Carlos']);
  });

  it('marca o acompanhante com privacidade ligada; a proprietária nunca é "privada"', () => {
    const e = novo();
    e.pessoas.find((p) => p.id === 'ana')!.privado = true;
    e.pessoas.find((p) => p.id === 'maria')!.privado = true;
    verificarPerdidas(e, as('07:31'));
    expect(e.saida[0]!.destinatarios.map((c) => [c.nome, c.proprietario, c.privado])).toEqual([
      ['Maria', true, false], ['Carlos', false, false], ['Ana', false, true],
    ]);
  });

  it('segue a tabela "Quando avisar"', () => {
    const e = novo();
    e.regras.tomada = { proprietario: false, parentes: true };
    abrir(e, 1, '07:01');
    expect(nomes(e.saida[0])).toEqual(['Carlos', 'Ana']);
  });

  it('sem ninguém para avisar, nada entra na fila (mas o histórico registra)', () => {
    const e = novo();
    e.regras.tomada = { proprietario: false, parentes: false };
    abrir(e, 1, '07:01');
    expect(e.saida).toHaveLength(0);
    expect(e.historico).toHaveLength(1);
  });

  it('pessoa sem telefone não vai para a fila', () => {
    const e = novo();
    e.pessoas[0]!.telefone = '  ';
    abrir(e, 1, '07:01');
    expect(e.saida).toHaveLength(0);
    expect(e.historico[0]!.avisados).toEqual(['Maria']);
  });

  it('estoque baixo avisa todos com a quantidade restante; evento repetido não duplica', () => {
    const e = novo();
    e.divisorias[2]!.quantidade = 3;
    abrir(e, 3, '12:01'); // Vitamina D: 3 → 2 (estoque baixo)
    abrir(e, 3, '12:02');
    expect(e.saida.map((a) => a.id)).toEqual(['tomada:2026-12-01:3', 'estoque:2026-12-01:3']);
    expect(e.saida[1]!.destinatarios).toHaveLength(3);
    expect(e.saida[1]!.dose!.quantidade).toBe(2);
  });

  it('caixa offline gera aviso sem dados de dose e com id por minuto', () => {
    const e = novo();
    definirOnline(e, false, as('09:00') + 1234);
    expect(e.saida[0]!.id).toBe(`offline:${Math.floor((as('09:00') + 1234) / 60_000)}`);
    expect(e.saida[0]!.dose).toBeUndefined();
    expect(e.saida[0]!.destinatarios).toHaveLength(3);
  });

  it('aviso entregue sai da fila e aviso vencido é descartado', () => {
    const e = novo();
    abrir(e, 1, '07:01');
    abrir(e, 2, '08:01');
    avisoEntregue(e, 'tomada:2026-12-01:1');
    expect(avisosParaEnviar(e, as('08:02')).map((a) => a.id)).toEqual(['tomada:2026-12-01:2']);
    expect(avisosParaEnviar(e, as('08:01') + AVISO_VALIDADE_MS + 1)).toHaveLength(0);
    expect(e.saida).toHaveLength(0);
  });

  it('todo aviso que o app gera passa na validação do serviço', () => {
    const e = novo();
    e.divisorias[2]!.quantidade = 3;
    tocar(e, 3, '12:00');
    abrir(e, 3, '12:01');
    verificarPerdidas(e, as('14:31'));
    definirOnline(e, false, as('15:00'));
    expect(e.saida.map((a) => a.tipo)).toEqual(['lembrete', 'tomada', 'estoque', 'perdida', 'perdida', 'perdida', 'offline']); // às 14:31, doses 1, 2 e 4 perdidas
    for (const a of e.saida) expect(lerAviso(JSON.stringify(a))).toEqual(a);
  });
});

const MARIA: Destinatario = { nome: 'Maria', telefone: '(71) 99876-5432', proprietario: true, privado: false };
const CARLOS: Destinatario = { nome: 'Carlos', telefone: '71 3333-4444', proprietario: false, privado: false };
const ANA: Destinatario = { nome: 'Ana', telefone: '(71) 98888-7777', proprietario: false, privado: true };

const aviso = (x: Partial<AvisoMsg> = {}): AvisoMsg => ({
  id: 'perdida:2026-12-01:2', tipo: 'perdida', em: as('08:31'),
  paciente: { nome: 'Maria', telefone: '(71) 99876-5432' },
  dose: { remedio: 'Losartana', dosagem: '50 mg', divisoria: 2, horario: '08:00', quantidade: 9 },
  destinatarios: [MARIA, CARLOS], ...x,
});

describe('contrato do aviso', () => {
  it('aceita o aviso que o app gera', () => {
    expect(lerAviso(JSON.stringify(aviso()))).toEqual(aviso());
    const { dose: _, ...semDose } = aviso({ tipo: 'offline' });
    expect(lerAviso(JSON.stringify(semDose))).toEqual(semDose);
  });

  it('recusa avisos malformados', () => {
    const ruim = (x: Record<string, unknown>) => lerAviso(JSON.stringify({ ...aviso(), ...x }));
    expect(lerAviso('não é json')).toBeNull();
    expect(ruim({ tipo: 'qualquer' })).toBeNull();
    expect(ruim({ id: '' })).toBeNull();
    expect(ruim({ em: 'ontem' })).toBeNull();
    expect(ruim({ paciente: { telefone: '1' } })).toBeNull();
    expect(ruim({ dose: undefined })).toBeNull(); // aviso de dose sem os dados da dose
    expect(ruim({ dose: { ...aviso().dose, divisoria: 5 } })).toBeNull();
    expect(ruim({ dose: { ...aviso().dose, horario: '8h' } })).toBeNull();
    expect(ruim({ dose: { ...aviso().dose, remedio: 'x'.repeat(41) } })).toBeNull();
    expect(ruim({ destinatarios: [{ nome: 'Maria', telefone: '1' }] })).toBeNull(); // sem proprietario/privado
    expect(ruim({ destinatarios: Array(11).fill(CARLOS) })).toBeNull();
  });

  it('status desconhecido do serviço vira "desligado"', () => {
    expect(lerStatusWhatsApp('conectado')).toBe('conectado');
    expect(lerStatusWhatsApp('???')).toBe('desligado');
  });
});

describe('telefone', () => {
  it.each([
    ['(71) 99876-5432', '5571998765432'],
    ['71 3333-4444', '557133334444'],
    ['071 99876-5432', '5571998765432'],
    ['+55 (71) 99876-5432', '5571998765432'],
    ['5571998765432', '5571998765432'],
    ['+351 912 345 678', '351912345678'],
    ['(55) 99876-5432', '5555998765432'], // DDD 55 (RS) não é confundido com o DDI
  ])('%s → %s', (entrada, saida) => expect(normalizarTelefone(entrada)).toBe(saida));

  it.each(['', '1234', '99876-5432', '(00) 99876-5432', 'abc'])('"%s" é inválido', (entrada) => {
    expect(normalizarTelefone(entrada)).toBeNull();
  });
});

describe('modelos de mensagem', () => {
  const fuso = 'America/Bahia';
  const texto = (tipo: AvisoMsg['tipo'], para: Destinatario, x: Partial<AvisoMsg> = {}) =>
    textoDoAviso(aviso({ tipo, ...x }), para, fuso);

  describe('para a proprietária', () => {
    it('hora da dose', () => {
      expect(texto('lembrete', MARIA, { em: as('08:00') })).toBe(
        '💊 Hora do remédio, Maria!\nLosartana 50 mg · divisória 2\nAbra a tampa da caixa para confirmar.');
    });
    it('dose registrada', () => {
      expect(texto('tomada', MARIA, { em: as('08:02') })).toBe('✅ Registrado às 08:02: Losartana 50 mg (divisória 2).');
    });
    it('dose perdida', () => {
      expect(texto('perdida', MARIA)).toBe('⚠️ Maria, a caixa não foi aberta para o remédio das 08:00: Losartana 50 mg.\n'
        + 'Se tiver dúvida se já tomou, não repita a dose. Pergunte ao médico ou ao farmacêutico.');
    });
    it('caixa offline', () => {
      expect(texto('offline', MARIA, { em: as('15:10'), dose: undefined })).toBe(
        '📡 A caixa está sem Wi-Fi desde 15:10. Os lembretes por horário não vão tocar até ela reconectar.');
    });
    it('estoque baixo', () => {
      expect(texto('estoque', MARIA, { dose: { ...aviso().dose!, quantidade: 2 } })).toBe(
        '📦 Restam 2 comprimidos de Losartana (divisória 2). Providencie a reposição.');
    });
  });

  describe('para os acompanhantes', () => {
    it('dose perdida, com o telefone da proprietária', () => {
      expect(texto('perdida', CARLOS)).toBe(
        '⚠️ Maria não abriu a caixa de remédios para a dose das 08:00 (Losartana).\nVale ligar para confirmar: (71) 99876-5432');
    });
    it('dose perdida sem telefone da proprietária não oferece ligar', () => {
      expect(texto('perdida', CARLOS, { paciente: { nome: 'Maria', telefone: '' } })).toBe(
        '⚠️ Maria não abriu a caixa de remédios para a dose das 08:00 (Losartana).');
    });
    it('caixa offline', () => {
      expect(texto('offline', CARLOS, { em: as('15:10'), dose: undefined })).toBe(
        '📡 A caixa de remédios de Maria está offline desde 15:10. Os lembretes podem não ter tocado. Vale confirmar com Maria.');
    });
    it('estoque baixo', () => {
      expect(texto('estoque', CARLOS, { dose: { ...aviso().dose!, quantidade: 2 } })).toBe(
        '📦 Está acabando o remédio Losartana de Maria: restam 2 comprimidos.');
    });
    it('dose registrada', () => {
      expect(texto('tomada', CARLOS, { em: as('08:02') })).toBe('✅ Maria abriu a caixa às 08:02 para o remédio Losartana.');
    });
    it('não recebem "hora da dose"', () => {
      expect(texto('lembrete', CARLOS)).toBeNull();
    });
  });

  describe('acompanhante com "esconder o nome do remédio"', () => {
    it('dose perdida cita só o horário', () => {
      expect(texto('perdida', ANA)).toBe(
        '⚠️ Maria não abriu a caixa de remédios para a dose das 08:00.\nVale ligar para confirmar: (71) 99876-5432');
    });
    it('estoque baixo cita só o horário', () => {
      expect(texto('estoque', ANA, { dose: { ...aviso().dose!, quantidade: 2 } })).toBe(
        '📦 Está acabando o remédio de Maria da dose das 08:00: restam 2 comprimidos.');
    });
    it('dose registrada cita só o horário', () => {
      expect(texto('tomada', ANA, { em: as('08:02') })).toBe('✅ Maria abriu a caixa às 08:02 para a dose das 08:00.');
    });
    it.each(['lembrete', 'tomada', 'perdida', 'offline', 'estoque'] as const)('"%s" nunca contém o remédio nem a dosagem', (tipo) => {
      const t = texto(tipo, ANA) ?? '';
      expect(t).not.toContain('Losartana');
      expect(t).not.toContain('50 mg');
    });
  });
});

function falso(respostas: Record<string, 'enviado' | 'sem_whatsapp' | 'erro'> = {}) {
  const enviados: { numero: string; texto: string }[] = [];
  const logs: string[] = [];
  let agora = as('08:31');
  const enviador: Enviador = {
    async enviar(numero, texto) {
      const r = respostas[numero] ?? 'enviado';
      if (r === 'erro') throw new Error('falhou');
      if (r === 'enviado') enviados.push({ numero, texto });
      return r;
    },
  };
  const d = new Despachante(enviador, {
    relogio: () => agora, esperar: async () => {}, log: (l) => logs.push(l), fusoHorario: 'America/Bahia',
  });
  d.pronto = true;
  return { d, enviados, logs, avancar: (ms: number) => { agora += ms; } };
}

describe('despachante do serviço', () => {
  it('cada destinatário recebe o modelo do seu papel, em ordem', async () => {
    const { d, enviados } = falso();
    expect(d.receber(aviso({ destinatarios: [MARIA, CARLOS, ANA] }))).toBe(3);
    await d.processar();
    expect(enviados.map((x) => x.numero)).toEqual(['5571998765432', '557133334444', '5571988887777']);
    expect(enviados[0]!.texto).toMatch(/^⚠️ Maria, a caixa não foi aberta/);
    expect(enviados[1]!.texto).toContain('(Losartana)');
    expect(enviados[2]!.texto).not.toContain('Losartana');
    expect(d.pendentes).toBe(0);
  });

  it('acompanhante que chegar num "hora da dose" é ignorado', async () => {
    const { d, enviados } = falso();
    expect(d.receber(aviso({ tipo: 'lembrete', destinatarios: [MARIA, CARLOS] }))).toBe(1);
    await d.processar();
    expect(enviados).toHaveLength(1);
  });

  it('ignora o mesmo aviso recebido duas vezes', async () => {
    const { d, enviados } = falso();
    d.receber(aviso());
    expect(d.receber(aviso())).toBe(0);
    await d.processar();
    expect(enviados).toHaveLength(2);
  });

  it('não manda duas vezes para o mesmo número nem para telefone inválido', async () => {
    const { d, enviados, logs } = falso();
    d.receber(aviso({ destinatarios: [MARIA, { ...CARLOS, telefone: '71998765432' }, { ...CARLOS, nome: 'Zé', telefone: '123' }] }));
    await d.processar();
    expect(enviados).toHaveLength(1);
    expect(logs.some((l) => l.includes('telefone inválido de Zé'))).toBe(true);
  });

  it('descarta aviso com mais de 6 horas', () => {
    const { d, avancar } = falso();
    avancar(AVISO_VALIDADE_MS + 1);
    expect(d.receber(aviso())).toBe(0);
  });

  it('guarda na fila até o WhatsApp conectar', async () => {
    const { d, enviados } = falso();
    d.pronto = false;
    d.receber(aviso());
    await d.processar();
    expect(enviados).toHaveLength(0);
    d.pronto = true;
    await d.processar();
    expect(enviados).toHaveLength(2);
  });

  it('respeita o limite de mensagens por janela', async () => {
    const { d, enviados, avancar } = falso();
    for (let i = 0; i < 12; i++) d.receber(aviso({ id: `a${i}` })); // 24 mensagens
    await d.processar();
    expect(enviados).toHaveLength(20);
    expect(d.pendentes).toBe(4);
    avancar(10 * 60_000 + 1);
    await d.processar();
    expect(enviados).toHaveLength(24);
  });

  it('número sem WhatsApp não trava a fila', async () => {
    const { d, enviados, logs } = falso({ '5571998765432': 'sem_whatsapp' });
    d.receber(aviso());
    await d.processar();
    expect(enviados.map((x) => x.numero)).toEqual(['557133334444']);
    expect(logs.some((l) => l.includes('não tem WhatsApp'))).toBe(true);
  });

  it('tenta de novo depois de erro e desiste na terceira falha', async () => {
    const { d, enviados } = falso({ '5571998765432': 'erro' });
    d.receber(aviso());
    await d.processar();
    await d.processar();
    expect(d.pendentes).toBe(2);
    await d.processar();
    expect(d.pendentes).toBe(0);
    expect(enviados.map((x) => x.numero)).toEqual(['557133334444']);
  });
});
