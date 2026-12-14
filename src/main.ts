import './estilo.css';
import { criarCentral } from './central';
import { conexaoLocal, conexaoMqtt, type Conexao } from './conexao';
import type { Pedido } from './contrato';
import { icones } from './icones';
import * as r from './regras';
import { comoLogin, guardarMotivo, lerSessao, limparSessao, pegarMotivo, salvarSessao, testarLogin, type Sessao } from './login';
import { confirmacao, desenhar, paginasPorAltura, painelConta, telaLogin, type Tela } from './telas';
import { transporteSimulado, type Simulado } from './transporte';
import type { Estado } from './tipos';

const url = import.meta.env.VITE_MQTT_URL as string | undefined;
const deviceId = (import.meta.env.VITE_DEVICE_ID as string | undefined) ?? 'disp01';
// Com servidor (url), toda tela pede login antes: o usuário e a senha são uma conta do broker.
// No modo demonstração (sem url) não há login: nada sai do navegador.
let sessao: Sessao | null = url ? lerSessao() : null;
let erroLogin: string | null = pegarMotivo();

// No modo demonstração a central roda aqui mesmo, com relógio falso que pode ser adiantado.
let relogio = new Date('2026-12-01T12:05:00').getTime();
const agora = () => (url ? Date.now() : relogio);

function exemplo(): Estado {
  const as = (hora: string, dia = '2026-12-01') => new Date(`${dia}T${hora}:00`).getTime();
  const e = r.estadoInicial(as('12:05'));
  e.divisorias[2]!.dias = [2, 4, 6]; // Vitamina D só às terças, quintas e sábados
  // Três dias anteriores para o painel da semana: tudo tomado, menos duas doses perdidas.
  const perdidas = ['2026-11-30:4', '2026-11-29:2'];
  for (const dia of ['2026-11-30', '2026-11-29', '2026-11-28']) {
    for (const d of [...e.divisorias].reverse().filter((x) => r.tomaNoDia(x, dia))) { // histórico: do mais novo ao mais velho
      const perdida = perdidas.includes(`${dia}:${d.numero}`);
      const em = as(d.horario, dia) + (perdida ? 31 : 2) * 60_000;
      e.historico.push({
        tipo: perdida ? 'perdida' : 'tomada',
        titulo: `${perdida ? 'Dose perdida' : 'Dose tomada'}: ${d.remedio} ${d.dosagem}`,
        detalhe: `Divisória ${d.numero}${perdida ? ` · horário ${d.horario}` : ' · tampa aberta'}`,
        em, avisados: r.destinatarios(e, perdida ? 'perdida' : 'tomada'),
        dia, dose: { divisoria: d.numero, remedio: d.remedio, dosagem: d.dosagem, horario: d.horario },
      });
    }
  }
  // Quantidades antes das três primeiras doses do dia.
  [13, 10, 3].forEach((q, i) => (e.divisorias[i]!.quantidade = q));
  for (const [n, h] of [[1, '07:01'], [2, '08:02'], [3, '12:04']] as const) {
    const base = { divisoria: n, doseId: r.doseId(e, n) };
    r.aplicarEvento(e, { tipo: 'aberta', ...base }, as(h));
  }
  e.saida = []; // histórico de exemplo não gera WhatsApp
  return e;
}

let simulado: Simulado | null = null;
let tiqueLocal: (() => void) | null = null;
let conexao: Conexao | null = null; // null = ainda na tela de login

let estado: Estado | null = null; // sempre a última cópia publicada pela central
let centralOnline = false;
let tela: Tela = 'inicio';
let confirmando: number | null = null;
let adicionando = false;
let editando: number | null = null;
let diaSelecionado: string | null = null; // painel da semana; null = hoje
let paginaHistorico = 0; // 0 = registros mais novos
let quebras: number[] | null = null; // páginas do Histórico para esta tela; null = medir de novo
let medidoCom = ''; // de que histórico e de que tela as quebras vieram

const app = document.querySelector<HTMLElement>('#app')!;
const nav = document.querySelector<HTMLElement>('#nav')!;
const demo = document.querySelector<HTMLElement>('#demo')!;
const faixa = document.querySelector<HTMLElement>('#faixa')!;
const janelaConta = document.querySelector<HTMLDialogElement>('#conta')!;

/** Sem login, só a tela de login existe: nada de menu, faixa ou dados. */
const naTelaDeLogin = () => !!url && !conexao;

function pintar() {
  nav.hidden = naTelaDeLogin();
  if (naTelaDeLogin()) {
    faixa.hidden = true;
    app.innerHTML = telaLogin(erroLogin);
    return;
  }
  faixa.hidden = centralOnline;
  faixa.textContent = estado
    ? 'Central desligada: os dados abaixo podem estar desatualizados.'
    : 'Conectando à central...';
  app.innerHTML = htmlDaTela();
  caberHistorico();
  nav.innerHTML = ([['inicio', 'Início'], ['divisorias', 'Divisórias'], ['avisos', 'Avisos'], ['historico', 'Histórico']] as const)
    .map(([id, nome]) => `<button data-tela="${id}" class="${tela === id ? 'ativo' : ''}">${icones[id]}${nome}</button>`).join('');
  const horaDemo = demo.querySelector('span');
  if (horaDemo) horaDemo.textContent = `DEMO ${new Date(agora()).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
}

/** Redesenha, menos enquanto a pessoa digita em um formulário. */
function atualizar() {
  if (naTelaDeLogin()) return; // não apagar o que a pessoa está digitando no login
  const digitando = (tela === 'avisos' && adicionando) || (tela === 'divisorias' && editando !== null);
  if (!digitando) pintar();
}

// Mensagem rápida embaixo da tela. O #toast é só o visual; quem fala com o leitor de tela é o #anuncio,
// uma região "aria-live" invisível que existe desde o início (região que aparece já com texto pode
// não ser anunciada).
const toast = document.querySelector<HTMLElement>('#toast')!;
const anuncio = document.querySelector<HTMLElement>('#anuncio')!;
let avisoTempo: ReturnType<typeof setTimeout> | undefined;
function avisar(texto: string, tipo: 'ok' | 'erro') {
  toast.className = tipo;
  toast.textContent = texto;
  toast.hidden = false;
  anuncio.setAttribute('aria-live', tipo === 'erro' ? 'assertive' : 'polite'); // erro interrompe; sucesso espera
  anuncio.textContent = '';
  setTimeout(() => { anuncio.textContent = texto; }, 50); // limpar antes faz repetir a mesma frase duas vezes
  clearTimeout(avisoTempo);
  avisoTempo = setTimeout(() => { toast.hidden = true; }, tipo === 'erro' ? 5000 : 2500);
}
const mostrarErro = (texto: string) => avisar(texto, 'erro');

/** Pede à central e, se ela aceitar, confirma o efeito. Quem chama decide o que fazer com o erro. */
async function pedirSemRedesenhar(p: Pedido): Promise<string | null> {
  if (!conexao) return 'Sem conexão com a central.';
  const antes = estado; // os nomes vêm do estado de antes do pedido
  const erro = await conexao.pedir(p);
  if (!erro && antes) avisar(confirmacao(p, antes), 'ok');
  return erro;
}

/** Para toques (interruptores, Tocar a caixa): recusado, mostra o motivo e redesenha, desfazendo o toque. */
async function pedir(p: Pedido): Promise<string | null> {
  const erro = await pedirSemRedesenhar(p);
  if (erro) { mostrarErro(erro); pintar(); }
  return erro;
}

function htmlDaTela(): string {
  return estado
    ? desenhar(tela, estado, agora(), {
        confirmando, adicionando, editando, demo: !url, diaSelecionado, usuario: sessao?.usuario ?? null, pagina: paginaHistorico, quebras,
      })
    : '<div class="cartao cinza">Aguardando os dados da central...</div>';
}

/**
 * Histórico sem rolar a tela. Desenha todos os registros uma vez, mede a altura de cada um e do que
 * sobra da página (título, rodapé, menu), e divide em páginas que cabem na janela deste aparelho.
 * Mede de novo só quando muda o histórico ou o tamanho da janela (girar o celular, por exemplo).
 */
function caberHistorico() {
  if (tela !== 'historico' || !estado?.historico.length) return;
  const chave = `${estado.historico.length}:${estado.historico[0]?.em}:${window.innerWidth}x${window.innerHeight}`;
  if (quebras && chave === medidoCom) return;
  const primeiro = quebras?.[paginaHistorico] ?? 0; // mantém na tela o registro que estava no topo
  quebras = null;
  app.innerHTML = htmlDaTela(); // tudo numa página só, para medir
  const itens = [...app.querySelectorAll<HTMLElement>('.historico .item')];
  const titulos = [...app.querySelectorAll<HTMLElement>('.historico .dia-historico')];
  // Título no meio da página tem 14px de margem em cima (o primeiro não tem; ver .dia-historico no CSS).
  const alturaTitulo = Math.max(...titulos.map((t) => t.offsetHeight)) + 14;
  const alturas = itens.map((x) => x.offsetHeight);
  const conteudo = alturas.reduce((a, b) => a + b, 0) + titulos.reduce((a, t) => a + t.offsetHeight + parseFloat(getComputedStyle(t).marginTop || '0'), 0);
  const fixo = document.documentElement.scrollHeight - conteudo; // o que não é registro nem título
  const disponivel = Math.max(window.innerHeight - fixo - 4, 1); // 4px de folga para bordas e arredondamento
  quebras = paginasPorAltura(alturas, estado.historico.map((x) => r.diaDe(x.em)), alturaTitulo, disponivel);
  medidoCom = chave;
  paginaHistorico = Math.max(0, quebras.filter((ini) => ini <= primeiro).length - 1);
  app.innerHTML = htmlDaTela();
}
let medida: ReturnType<typeof setTimeout> | undefined;
window.addEventListener('resize', () => { // girar o celular, teclado, janela do PC
  clearTimeout(medida);
  medida = setTimeout(() => { if (tela === 'historico') pintar(); }, 150);
});

nav.addEventListener('click', (ev) => {
  const alvo = (ev.target as HTMLElement).closest<HTMLElement>('[data-tela]');
  if (!alvo) return;
  tela = alvo.dataset.tela as Tela;
  confirmando = null;
  adicionando = false;
  editando = null;
  paginaHistorico = 0; // abrir o Histórico começa pelo mais novo
  window.scrollTo(0, 0);
  pintar();
});

app.addEventListener('click', (ev) => {
  const alvo = ev.target as HTMLElement;
  const pagina = alvo.closest<HTMLButtonElement>('[data-pagina]');
  if (pagina) {
    const paraTras = Number(pagina.dataset.pagina) < paginaHistorico;
    paginaHistorico = Number(pagina.dataset.pagina);
    pintar();
    // O foco fica no mesmo botão; se ele ficou desligado (primeira/última página), vai para o outro.
    const botoes = app.querySelectorAll<HTMLButtonElement>('[data-pagina]');
    const mesmo = botoes[paraTras ? 0 : 1];
    (mesmo && !mesmo.disabled ? mesmo : botoes[paraTras ? 1 : 0])?.focus();
    return;
  }
  const ver = alvo.closest<HTMLButtonElement>('[data-ver-senha]');
  if (ver) {
    const campo = ver.parentElement!.querySelector('input')!;
    const mostrando = campo.type === 'text';
    campo.type = mostrando ? 'password' : 'text';
    ver.textContent = mostrando ? 'Mostrar' : 'Esconder';
    ver.setAttribute('aria-label', mostrando ? 'Mostrar senha' : 'Esconder senha');
    return;
  }
  if (alvo.closest('[data-conta]')) { abrirConta(); return; }
  if (alvo.closest('[data-adicionar]')) { adicionando = true; pintar(); return; }
  const editar = alvo.closest<HTMLElement>('[data-editar]');
  if (editar) { editando = Number(editar.dataset.editar); pintar(); return; }
  if (alvo.closest('[data-cancelar]')) { editando = null; pintar(); return; }
  const dia = alvo.closest<HTMLElement>('[data-dia]');
  if (dia) {
    diaSelecionado = dia.dataset.dia ?? null;
    pintar();
    app.querySelector<HTMLElement>(`[data-dia="${diaSelecionado}"]`)?.focus(); // teclado continua no mesmo dia
    return;
  }
  const botao = alvo.closest<HTMLElement>('[data-alertar]');
  if (!botao || !estado) return;
  const numero = Number(botao.dataset.alertar);
  const d = estado.divisorias.find((x) => x.numero === numero);
  if (!d || r.bloqueioDeAlerta(estado, numero)) return;
  if (r.ehAntecipada(estado, d, agora()) && confirmando !== numero) { confirmando = numero; pintar(); return; }
  confirmando = null;
  void pedir({ tipo: 'lembrar', divisoria: numero });
  pintar();
});

app.addEventListener('change', (ev) => {
  const alvo = ev.target as HTMLInputElement;
  if (alvo.closest('form')) return; // campos de formulário só valem ao salvar
  const valor = alvo.checked;
  if (alvo.dataset.pessoa) void pedir({ tipo: 'ativar_pessoa', pessoa: alvo.dataset.pessoa, valor });
  if (alvo.dataset.privado) void pedir({ tipo: 'privacidade', pessoa: alvo.dataset.privado, valor });
  if (alvo.dataset.regra) {
    const [evento, quem] = alvo.dataset.regra.split(':') as [keyof Estado['regras'], 'proprietario' | 'parentes'];
    void pedir({ tipo: 'regra', evento, quem, valor });
  }
});

app.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const form = ev.target as HTMLFormElement;
  const f = new FormData(form);
  const campo = (n: string) => String(f.get(n) ?? '').trim();
  const salvar = form.querySelector<HTMLButtonElement>('button.principal')!;
  const ocupado = (sim: boolean) => { salvar.disabled = sim; };

  if (form.id === 'login' && url) {
    const s: Sessao = { usuario: campo('usuario'), senha: String(f.get('senha') ?? '') }; // senha sem trim
    const aviso = form.querySelector<HTMLElement>('#erro-login')!;
    const mostrar = (erro: string | null) => { aviso.hidden = !erro; aviso.textContent = erro ?? ''; };
    if (!s.usuario || !s.senha) { mostrar('Preencha o usuário e a senha.'); return; }
    mostrar(null);
    ocupado(true);
    salvar.textContent = 'Entrando...';
    void testarLogin(url, s).then((erro) => {
      if (erro) {
        ocupado(false);
        salvar.textContent = 'Entrar';
        mostrar(erro);
        form.querySelector<HTMLInputElement>('[name=senha]')?.select();
        return;
      }
      salvarSessao(s, f.get('lembrar') === 'on');
      sessao = s;
      erroLogin = null;
      iniciar(conexaoMqtt(url, deviceId, comoLogin(s)));
      pintar();
    });
    return;
  }

  if (!estado || !conexao) return;

  if (form.id === 'cadastro') {
    const dados = {
      numero: Number(campo('numero')), remedio: campo('remedio'), dosagem: campo('dosagem'), horario: campo('horario'),
      quantidade: Number(campo('quantidade')), capacidade: Number(campo('capacidade')),
      dias: f.getAll('dias').map(Number),
    };
    const aviso = form.querySelector<HTMLElement>('#erro-cadastro')!;
    const mostrar = (erro: string | null) => { aviso.hidden = !erro; aviso.textContent = erro ?? ''; };
    // Conferido aqui para a resposta ser imediata; a central confere de novo antes de salvar.
    const local = r.erroDeCadastro(estado, dados);
    if (local) { mostrar(local); return; }
    ocupado(true);
    void pedirSemRedesenhar({ tipo: 'cadastrar', dados }).then((erro) => {
      ocupado(false);
      mostrar(erro); // mantém o que a pessoa digitou
      if (!erro) { editando = null; pintar(); }
    });
    return;
  }

  if (!campo('nome')) return;
  ocupado(true);
  void pedirSemRedesenhar({
    tipo: 'adicionar_pessoa', nome: campo('nome'), papel: campo('papel'), telefone: campo('telefone'), privado: f.get('privado') === 'on',
  }).then((erro) => {
    ocupado(false);
    if (erro) { mostrarErro(erro); return; }
    adicionando = false;
    pintar();
  });
});

/** Liga a conexão e passa a receber o estado da central. */
function iniciar(c: Conexao) {
  conexao = c;
  c.conectar({
    estado: (e) => { estado = e; atualizar(); },
    central: (online) => { centralOnline = online; atualizar(); },
    recusado: () => sair('Sua senha mudou ou a conta foi removida. Entre de novo.'),
  });
}

/** Sai da conta. Recarregar a página apaga da memória o estado (remédios, telefones). */
/** Janela da conta, aberta pelo avatar do Início: quem entrou e o botão Sair. */
function abrirConta() {
  janelaConta.innerHTML = painelConta(sessao?.usuario ?? null);
  janelaConta.showModal();
}
janelaConta.addEventListener('click', (ev) => {
  if (ev.target === janelaConta) { janelaConta.close(); return; } // toque fora do cartão fecha
  if ((ev.target as HTMLElement).closest('[data-sair]')) sair(null);
});

function sair(motivo: string | null) {
  limparSessao();
  guardarMotivo(motivo);
  location.reload();
}

if (!url) {
  const sim = transporteSimulado();
  simulado = sim;
  iniciar(conexaoLocal((publicar) => {
    const c = criarCentral({ estado: exemplo(), dispositivo: sim, agora, publicar });
    tiqueLocal = c.tique;
    return c;
  }));
} else if (sessao) {
  iniciar(conexaoMqtt(url, deviceId, comoLogin(sessao)));
}

if (simulado) {
  const sim = simulado;
  demo.hidden = false;
  demo.innerHTML = '<span></span><button data-a="tempo">+30 min</button><button data-a="tampa">Abrir tampa</button><button data-a="wifi">Wi-Fi liga/desliga</button><button data-a="zerar">Reiniciar</button>';
  demo.addEventListener('click', (ev) => {
    const acao = (ev.target as HTMLElement).dataset.a;
    if (acao === 'tempo') { relogio += 30 * 60_000; tiqueLocal?.(); atualizar(); }
    if (acao === 'tampa') sim.abrirTampa();
    if (acao === 'wifi') sim.alternarWifi();
    if (acao === 'zerar') location.reload();
  });
}
// A central publica o que muda; o relógio da tela (próxima dose, demo) anda por aqui.
setInterval(() => {
  if (!url) { relogio += 15_000; tiqueLocal?.(); }
  atualizar();
}, 15_000);
pintar();
