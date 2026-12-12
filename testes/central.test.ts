import { describe, expect, it } from 'vitest';
import { criarCentral } from '../src/central';
import { conexaoLocal } from '../src/conexao';
import { idDoPedido, lerAcao, lerResposta, type AcaoMsg, type AvisoMsg, type ComandoMsg, type Pedido } from '../src/contrato';
import { lerEstado, restaurarEstado } from '../src/estado';
import { doseId, estadoInicial } from '../src/regras';
import type { Ouvintes, Transporte } from '../src/transporte';
import type { Estado } from '../src/tipos';

const as = (h: string, dia = '2026-12-01') => new Date(`${dia}T${h}:00`).getTime();

function montar(inicio = '06:00') {
  let agora = as(inicio);
  const comandos: ComandoMsg[] = [];
  const avisos: AvisoMsg[] = [];
  const publicados: Estado[] = [];
  let caixa!: Ouvintes;
  const dispositivo: Transporte = {
    conectar(o) { caixa = o; },
    enviar(c) { comandos.push(c); },
    avisar(a) { avisos.push(a); return true; },
  };
  const c = criarCentral({
    estado: estadoInicial(agora), dispositivo, agora: () => agora,
    publicar: (e) => publicados.push(JSON.parse(JSON.stringify(e))),
  });
  c.iniciar();
  caixa.online(true);
  let n = 0;
  const pedir = (p: Pedido) => c.acao({ ...p, id: `t${n++}` } as AcaoMsg);
  return { c, e: c.estado, comandos, avisos, publicados, caixa: () => caixa, pedir, ir: (h: string) => { agora = as(h); } };
}

describe('central', () => {
  it('manda o alarme na hora, sem depender de tela aberta', () => {
    const t = montar();
    t.ir('06:59'); t.c.tique();
    expect(t.comandos).toHaveLength(0);
    t.ir('07:00'); t.c.tique();
    expect(t.comandos).toEqual([{ tipo: 'alertar', divisoria: 1, doseId: '2026-12-01:1' }]);
  });

  it('evento da caixa muda o estado e é publicado para as telas', () => {
    const t = montar();
    const antes = t.publicados.length;
    t.caixa().evento({ tipo: 'aberta', divisoria: 1, doseId: doseId(t.e, 1) });
    expect(t.publicados.length).toBe(antes + 1);
    expect(t.publicados.at(-1)!.doses[1]).toBe('tomada');
  });

  it('só publica quando algo muda', () => {
    const t = montar();
    const antes = t.publicados.length;
    t.c.tique(); t.c.tique();
    expect(t.publicados.length).toBe(antes);
  });

  it('WhatsApp: guarda os avisos enquanto o serviço está desligado e entrega quando ele volta', () => {
    const t = montar();
    t.caixa().evento({ tipo: 'aberta', divisoria: 1, doseId: doseId(t.e, 1) });
    expect(t.avisos).toHaveLength(0);
    expect(t.e.saida).toHaveLength(1);
    t.caixa().whatsapp('aguardando_qr');
    expect(t.avisos.map((a) => a.id)).toEqual(['tomada:2026-12-01:1']);
    expect(t.e.saida).toHaveLength(0);
  });

  it('perder o broker não gera "caixa offline", mas a caixa cair gera', () => {
    const t = montar();
    t.caixa().semConexao!();
    expect(t.e.dispositivo.online).toBe(false);
    expect(t.e.historico).toHaveLength(0);
    t.caixa().online(true);
    t.caixa().online(false);
    expect(t.e.historico[0]!.tipo).toBe('offline');
  });

  describe('pedidos do app', () => {
    it('lembrar agora manda o alarme; recusa o que não pode', () => {
      const t = montar();
      expect(t.pedir({ tipo: 'lembrar', divisoria: 2 })).toBeNull();
      expect(t.comandos.at(-1)).toEqual({ tipo: 'alertar', divisoria: 2, doseId: '2026-12-01:2' });
      t.caixa().evento({ tipo: 'aberta', divisoria: 2, doseId: doseId(t.e, 2) });
      expect(t.pedir({ tipo: 'lembrar', divisoria: 2 })).toBe('Essa dose já foi atendida hoje.');
      t.caixa().online(false);
      expect(t.pedir({ tipo: 'lembrar', divisoria: 1 })).toBe('A caixa está offline.');
    });

    it('cadastro com erro volta a mensagem; cadastro dentro da janela já toca', () => {
      const t = montar('12:40');
      const dados = (horario: string) => ({ numero: 4, remedio: 'Atenolol', dosagem: '25 mg', horario, quantidade: 5, capacidade: 14, dias: [0, 1, 2, 3, 4, 5, 6] });
      expect(t.pedir({ tipo: 'cadastrar', dados: dados('12:20') })).toMatch(/divisória 3/);
      expect(t.comandos).toHaveLength(0);
      expect(t.pedir({ tipo: 'cadastrar', dados: dados('12:31') })).toBeNull(); // janela 12:31–13:01, agora 12:40
      expect(t.comandos).toEqual([{ tipo: 'alertar', divisoria: 4, doseId: '2026-12-01:4' }]);
      expect(t.publicados.at(-1)!.divisorias[3]!.remedio).toBe('Atenolol');
    });

    it('acompanhantes e regras', () => {
      const t = montar();
      expect(t.pedir({ tipo: 'ativar_pessoa', pessoa: 'carlos', valor: false })).toBeNull();
      expect(t.e.pessoas[1]!.ativo).toBe(false);
      expect(t.pedir({ tipo: 'privacidade', pessoa: 'ana', valor: true })).toBeNull();
      expect(t.e.pessoas[2]!.privado).toBe(true);
      expect(t.pedir({ tipo: 'privacidade', pessoa: 'maria', valor: true })).toMatch(/proprietária/);
      expect(t.pedir({ tipo: 'ativar_pessoa', pessoa: 'ninguem', valor: true })).toBe('Pessoa não encontrada.');
      expect(t.pedir({ tipo: 'regra', evento: 'tomada', quem: 'parentes', valor: true })).toBeNull();
      expect(t.e.regras.tomada.parentes).toBe(true);
      expect(t.pedir({ tipo: 'regra', evento: 'lembrete', quem: 'parentes', valor: true })).toMatch(/só para a proprietária/);
      expect(t.e.regras.lembrete.parentes).toBe(false);
    });

    it('adicionar acompanhante', () => {
      const t = montar();
      expect(t.pedir({ tipo: 'adicionar_pessoa', nome: ' João ', papel: 'Neto', telefone: '(71) 9', privado: true })).toBeNull();
      expect(t.e.pessoas[3]).toMatchObject({ nome: 'João', proprietario: false, ativo: true, privado: true });
      expect(t.pedir({ tipo: 'adicionar_pessoa', nome: '  ', papel: '', telefone: '1', privado: false })).toBe('Informe o nome.');
      expect(t.pedir({ tipo: 'adicionar_pessoa', nome: 'Zé', papel: '', telefone: ' ', privado: false })).toBe('Informe o telefone.');
      for (let i = 0; i < 16; i++) t.pedir({ tipo: 'adicionar_pessoa', nome: `P${i}`, papel: '', telefone: '1', privado: false });
      expect(t.pedir({ tipo: 'adicionar_pessoa', nome: 'Demais', papel: '', telefone: '1', privado: false })).toBe('Limite de 20 pessoas.');
      expect(new Set(t.e.pessoas.map((p) => p.id)).size).toBe(20); // ids únicos
      expect(lerEstado(t.publicados.at(-1))).not.toBeNull(); // continua válido para as telas
    });
  });
});

describe('contrato de pedidos', () => {
  it('aceita cada tipo de pedido', () => {
    const ok: AcaoMsg[] = [
      { id: 'a', tipo: 'lembrar', divisoria: 4 },
      { id: 'b', tipo: 'cadastrar', dados: { numero: 1, remedio: 'X', dosagem: '1 mg', horario: '08:00', quantidade: 1, capacidade: 2, dias: [1, 3] } },
      { id: 'c', tipo: 'ativar_pessoa', pessoa: 'ana', valor: false },
      { id: 'd', tipo: 'privacidade', pessoa: 'ana', valor: true },
      { id: 'e', tipo: 'regra', evento: 'offline', quem: 'parentes', valor: false },
      { id: 'f', tipo: 'adicionar_pessoa', nome: 'João', papel: 'Neto', telefone: '1', privado: false },
    ];
    for (const a of ok) expect(lerAcao(JSON.stringify(a))).toEqual(a);
  });

  it('recusa pedidos malformados', () => {
    for (const ruim of [
      'x', '{}', { tipo: 'lembrar', divisoria: 1 }, { id: 'a', tipo: 'apagar_tudo' }, { id: 'a', tipo: 'lembrar', divisoria: 5 },
      { id: 'a', tipo: 'regra', evento: 'qualquer', quem: 'parentes', valor: true },
      { id: 'a', tipo: 'regra', evento: 'tomada', quem: 'vizinhos', valor: true },
      { id: 'a', tipo: 'cadastrar', dados: { numero: 1, remedio: 'X', dosagem: '1', horario: '08:00', quantidade: null, capacidade: 1 } },
      { id: 'a', tipo: 'adicionar_pessoa', nome: 'x'.repeat(61), papel: '', telefone: '1', privado: false },
    ]) expect(lerAcao(typeof ruim === 'string' ? ruim : JSON.stringify(ruim))).toBeNull();
  });

  it('id de pedido inválido ainda pode ser respondido', () => {
    expect(idDoPedido(JSON.stringify({ id: 'abc', tipo: 'apagar_tudo' }))).toBe('abc');
    expect(idDoPedido('{}')).toBeNull();
    expect(lerResposta(JSON.stringify({ id: 'abc', erro: null }))).toEqual({ id: 'abc', erro: null });
    expect(lerResposta(JSON.stringify({ id: 'abc', erro: 3 }))).toBeNull();
  });
});

describe('estado que chega pela rede', () => {
  const copia = () => JSON.parse(JSON.stringify(estadoInicial(as('06:00')))) as Record<string, any>;

  it('aceita o estado da central', () => {
    const e = estadoInicial(as('06:00'));
    expect(lerEstado(JSON.parse(JSON.stringify(e)))).toEqual(e);
  });

  it('recusa HTML no lugar do horário e outros dados que quebrariam a tela', () => {
    const casos: ((e: Record<string, any>) => void)[] = [
      (e) => { e.divisorias[0].horario = '<img src=x onerror=alert(1)>'; },
      (e) => { e.divisorias[0].quantidade = '3'; },
      (e) => { e.divisorias[0].numero = 9; },
      (e) => { e.divisorias.push({ ...e.divisorias[0] }); }, // número repetido
      (e) => { delete e.doses[2]; },
      (e) => { e.doses[1] = 'explodida'; },
      (e) => { e.pessoas[1].proprietario = true; }, // duas proprietárias
      (e) => { e.historico.push({ tipo: 'outro', titulo: '', detalhe: '', em: 0, avisados: [] }); },
      (e) => { e.regras.tomada = null; },
      (e) => { e.dispositivo = null; },
    ];
    for (const estragar of casos) {
      const e = copia();
      estragar(e);
      expect(lerEstado(e)).toBeNull();
    }
  });

  it('restaura estado salvo em formato antigo', () => {
    const e = copia();
    delete e.regras.lembrete;
    for (const p of e.pessoas) delete p.privado;
    e.divisorias.push({ numero: 5, remedio: 'Sinvastatina', dosagem: '20 mg', horario: '20:00', quantidade: 6, capacidade: 14 });
    e.doses[5] = 'pendente';
    e.saida = [{ id: 'velho', tipo: 'tomada', titulo: 'x', detalhe: 'y', em: 0, destinatarios: [] }];
    e.dispositivo.online = true;
    e.whatsapp = 'conectado';
    const r = restaurarEstado(e, as('09:00'))!;
    expect(r).not.toBeNull();
    expect(r.regras.lembrete).toEqual({ proprietario: true, parentes: false });
    expect(r.pessoas.every((p) => p.privado === false)).toBe(true);
    expect(r.divisorias.map((d) => d.numero)).toEqual([1, 2, 3, 4]);
    expect(r.doses[5]).toBeUndefined();
    expect(r.saida).toEqual([]);
    expect(r.dispositivo.online).toBe(false); // até a caixa confirmar
    expect(r.whatsapp).toBe('desligado');
    expect(r.iniciadoEm).toBe(as('09:00'));
  });
});

describe('conexão local (modo demonstração)', () => {
  it('a tela recebe cópias: mexer nelas não altera a central', async () => {
    const recebidos: Estado[] = [];
    let central!: ReturnType<typeof criarCentral>;
    const dispositivo: Transporte = { conectar(o) { o.online(true); }, enviar() {}, avisar: () => false };
    const conexao = conexaoLocal((publicar) => {
      central = criarCentral({ estado: estadoInicial(as('06:00')), dispositivo, agora: () => as('06:00'), publicar });
      return central;
    });
    conexao.conectar({ estado: (e) => recebidos.push(e), central: () => {} });
    recebidos.at(-1)!.divisorias[0]!.remedio = 'adulterado';
    expect(central.estado.divisorias[0]!.remedio).toBe('Omeprazol');
    expect(await conexao.pedir({ tipo: 'regra', evento: 'lembrete', quem: 'parentes', valor: true })).toMatch(/proprietária/);
    expect(await conexao.pedir({ tipo: 'ativar_pessoa', pessoa: 'ana', valor: false })).toBeNull();
    expect(recebidos.at(-1)!.pessoas[2]!.ativo).toBe(false);
  });
});
