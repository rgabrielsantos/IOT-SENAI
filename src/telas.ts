import { agendaDe, agruparPorDia, duracaoDoEstoque, somarDias, type DiaAgenda, type Situacao } from './agenda';
import { icones } from './icones';
import { TOTAL_DIVISORIAS } from './contrato';
import { bloqueioDeAlerta, descreverDias, ehAntecipada, ESTOQUE_BAIXO, horarioDaDose, TODOS_OS_DIAS, TOLERANCIA_MIN, tomaNoDia } from './regras';
import type { Pedido } from './contrato';
import type { Dispositivo, Estado, EventoAviso, Registro, StatusDose } from './tipos';

export type Tela = 'inicio' | 'divisorias' | 'avisos' | 'historico';

export interface Interface {
  confirmando: number | null;
  adicionando: boolean;
  editando: number | null; // divisória com o formulário de cadastro aberto
  demo: boolean;
  diaSelecionado: string | null; // dia aberto no painel da semana (null = hoje)
  usuario?: string | null; // conta que entrou (null = modo demonstração, sem login)
  pagina?: number; // página do Histórico (0 = mais nova)
  quebras?: number[] | null; // onde começa cada página do Histórico (null = tudo numa página, para medir)
}

// Tudo que vem do usuário passa por aqui antes de virar HTML.
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const hhmm = (ms: number) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

const SELOS: Record<StatusDose, [string, string]> = {
  pendente: ['Pendente', 'info'], alertando: ['Alarme', 'alerta'], tomada: ['Tomada', 'ok'], perdida: ['Perdida', 'erro'],
};

const SITUACOES: Record<Situacao, [string, string]> = { ...SELOS, prevista: ['Prevista', 'neutro'] };

// Marcas do painel da semana: cada situação tem forma própria, não só cor (daltonismo, sol na tela).
// Pendente e prevista são o mesmo "ainda não tomou": anel vazio, azul hoje e cinza nos próximos dias.
const MARCAS: Record<Situacao, string> = { tomada: '✓', perdida: '✕', alertando: '!', pendente: '', prevista: '' };
const LEGENDA: [Situacao, string][] = [['tomada', 'Tomada'], ['perdida', 'Perdida'], ['alertando', 'Alarme'], ['pendente', 'A tomar']];

const dataLonga = (dia: string) => {
  const t = new Date(`${dia}T12:00:00`).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
  return t[0]!.toUpperCase() + t.slice(1);
};
const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`;

/**
 * O dia escolhido em uma frase, no lugar dos três blocos de números: "3 de 4 tomadas · falta 1".
 * Vazio quando o dia não tem doses (a lista logo abaixo já diz isso).
 */
export function resumoDoDia(d: DiaAgenda): string {
  const n = d.doses.length;
  if (!n) return '';
  const conta = (s: Situacao) => d.doses.filter((x) => x.situacao === s).length;
  if (!d.passado && !d.hoje) return `${plural(n, 'remédio', 'remédios')}, o primeiro às ${d.doses[0]!.horario}`;
  const tomadas = conta('tomada');
  if (tomadas === n) return n === 1 ? 'Dose tomada ✓' : `Todas as ${n} doses tomadas ✓`;
  const faltam = conta('pendente') + conta('alertando');
  const perdidas = conta('perdida');
  return [
    `${tomadas} de ${n} ${n === 1 ? 'tomada' : 'tomadas'}`,
    faltam ? `${faltam === 1 ? 'falta' : 'faltam'} ${faltam}` : '',
    perdidas ? plural(perdidas, 'perdida', 'perdidas') : '',
  ].filter(Boolean).join(' · ');
}

/** Painel da semana: 3 dias antes, hoje e 3 dias depois. Tocar num dia mostra as doses dele. */
function semana(e: Estado, selecionado: string | null): string {
  const dias = agendaDe(e);
  const atual = dias.find((d) => d.dia === selecionado) ?? dias.find((d) => d.hoje)!;

  const faixa = dias.map((d) => {
    const data = new Date(`${d.dia}T12:00:00`);
    const sem = data.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '');
    const tomadas = d.doses.filter((x) => x.situacao === 'tomada').length;
    // A contagem em texto carrega a informação; as marcas reforçam com forma e cor.
    const contagem = d.passado ? (d.doses.length ? `${tomadas}/${d.doses.length}` : '—') : d.hoje ? `${tomadas}/${d.doses.length}` : String(d.doses.length);
    const rotulo = `${dataLonga(d.dia)}${d.hoje ? ', hoje' : ''}: ${d.passado
      ? (d.doses.length ? `${tomadas} de ${d.doses.length} doses tomadas` : 'sem registros')
      : d.hoje ? `${tomadas} de ${plural(d.doses.length, 'remédio', 'remédios')} tomados` : plural(d.doses.length, 'remédio', 'remédios')}`;
    return `<button class="dia${d.hoje ? ' hoje' : ''}${d === atual ? ' sel' : ''}${d.passado ? ' passado' : ''}" data-dia="${d.dia}"
        aria-pressed="${d === atual}" aria-label="${esc(rotulo)}">
      <small>${d.hoje ? 'hoje' : esc(sem)}</small><b>${data.getDate()}</b>
      <span class="pontos" aria-hidden="true">${d.doses.map((x) => `<i class="${x.situacao}">${MARCAS[x.situacao]}</i>`).join('')}</span>
      <small class="conta">${contagem}</small></button>`;
  }).join('');

  const lista = atual.doses.length
    ? atual.doses.map((x) => {
        const [texto, cor] = SITUACOES[x.situacao];
        return `<li class="dose"><span class="hora-pill">${esc(x.horario)}</span>
          <span class="meio"><b>${esc(x.remedio)}</b><small>${esc(x.dosagem)} · Divisória ${x.divisoria}</small></span>
          <span class="selo ${cor}">${texto}</span></li>`;
      }).join('')
    : `<li class="vazio">${atual.passado ? 'Nenhum registro neste dia.' : e.divisorias.length ? 'Nenhum remédio neste dia.' : 'Nenhum remédio cadastrado.'}</li>`;

  return `<div class="cartao painel">
    <b>Sua semana</b>
    <div class="semana" role="group" aria-label="Dias da semana">${faixa}</div>
    <p class="legenda" aria-hidden="true">${LEGENDA.map(([s, nome]) => `<span><i class="${s}">${MARCAS[s]}</i>${nome}</span>`).join('')}</p>
    <div class="detalhe-dia" aria-live="polite">
      <h2>${dataLonga(atual.dia)}${atual.hoje ? ' · hoje' : ''}</h2>
      ${resumoDoDia(atual) ? `<p class="resumo">${resumoDoDia(atual)}</p>` : ''}
      <ul class="doses">${lista}</ul>
    </div></div>`;
}

export type NivelCaixa = 'ok' | 'alerta' | 'erro';

/**
 * Estado da caixa em uma frase. Com tudo certo, só "Caixa conectada"; o detalhe (e o que fazer)
 * aparece apenas quando há algo errado. Sem conexão vem primeiro: aí tampa e Wi-Fi são desconhecidos.
 */
export function estadoDaCaixa(d: Dispositivo): [NivelCaixa, string, string | null] {
  if (!d.online) return ['erro', 'Caixa sem conexão', 'Confira se ela está na tomada e se o Wi-Fi da casa está funcionando.'];
  if (d.tampaAberta) return ['alerta', 'Tampa aberta', 'Feche a tampa depois de pegar o remédio.'];
  if (d.rssi <= -75) return ['alerta', 'Wi-Fi fraco', 'Se a caixa cair com frequência, aproxime-a do roteador.'];
  return ['ok', 'Caixa conectada', null];
}

const SINAL_CAIXA: Record<NivelCaixa, string> = { ok: '✓', alerta: '!', erro: '✕' };

function caixa(d: Dispositivo): string {
  const [nivel, texto, dica] = estadoDaCaixa(d);
  return `<div class="caixa ${nivel}" role="status"><i aria-hidden="true">${SINAL_CAIXA[nivel]}</i>
    <span><b>${texto}</b>${dica ? `<small>${dica}</small>` : ''}</span></div>`;
}

/**
 * Cartão da próxima dose quando não há mais nenhuma hoje: diz como foi o dia e quando é a próxima,
 * em vez de só "nenhuma dose pendente".
 */
export function semProxima(e: Estado): [string, string] {
  if (!e.divisorias.length) return ['Nenhum remédio cadastrado', 'Cadastre os remédios na aba Divisórias.'];
  const [hoje, ...depois] = agendaDe(e, 0, 7);
  const tomadas = hoje!.doses.filter((x) => x.situacao === 'tomada').length;
  const titulo = !hoje!.doses.length ? 'Nenhum remédio hoje'
    : tomadas === hoje!.doses.length ? 'Tudo tomado hoje ✓'
    : 'Sem mais doses hoje';
  const dia = depois.find((d) => d.doses.length);
  if (!dia) return [titulo, ''];
  const x = dia.doses[0]!;
  const quando = dia.dia === somarDias(e.dia, 1) ? 'amanhã'
    : new Date(`${dia.dia}T12:00:00`).toLocaleDateString('pt-BR', { weekday: 'long' });
  return [titulo, `Próxima: ${quando} às ${x.horario} · ${x.remedio} ${x.dosagem}`];
}

function inicio(e: Estado, agora: number, confirmando: number | null, diaSelecionado: string | null, usuario: string | null): string {
  const dono = e.pessoas.find((p) => p.proprietario)!;
  const d = e.dispositivo;
  const ordenadas = [...e.divisorias].sort((a, b) => a.horario.localeCompare(b.horario));
  const prox = ordenadas.filter((x) => tomaNoDia(x, e.dia)).find((x) => e.doses[x.numero] === 'alertando'
    || (e.doses[x.numero] === 'pendente' && agora <= horarioDaDose(e.dia, x.horario) + TOLERANCIA_MIN * 60_000));

  const [titulo, sub] = semProxima(e);
  let cartao = `<div class="cartao proxima vazia"><b>${titulo}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
  if (prox) {
    const bloqueio = bloqueioDeAlerta(e, prox.numero);
    const rotulo = e.doses[prox.numero] === 'alertando' ? 'Alarme tocando: abra a tampa'
      : bloqueio === 'offline' ? 'Caixa sem conexão'
      : bloqueio === 'sem_estoque' ? 'Sem estoque'
      : confirmando === prox.numero ? 'Tocar mesmo assim'
      : 'Tocar a caixa agora';
    cartao = `<div class="cartao proxima"><small>Próxima dose</small>
      <div class="linha"><span class="hora">${esc(prox.horario)}</span>
        <span><b>${esc(prox.remedio)} ${esc(prox.dosagem)}</b><br><small>Divisória ${prox.numero} · 1 comprimido</small></span></div>
      <button data-alertar="${prox.numero}" ${bloqueio ? 'disabled' : ''}>${rotulo}</button>
      ${!bloqueio && confirmando === prox.numero && ehAntecipada(e, prox, agora) ? '<p><small>Ainda não está no horário. Toque de novo para a caixa tocar agora.</small></p>' : ''}
    </div>`;
  }

  return `<div class="topo"><div><small>${dataLonga(e.dia)}</small><h1>Olá, ${esc(dono.nome)}</h1></div>${botaoConta(usuario ?? dono.nome)}</div>
    ${caixa(d)}
    ${cartao}
    ${semana(e, diaSelecionado)}`;
}

// Semana começando na segunda, como no calendário escolar e de trabalho. Três letras, não uma:
// com "S T Q Q S S D" não dá para saber qual Q é quarta e qual S é sábado.
const DIAS_FORM: [number, string, string][] = [
  [1, 'Seg', 'Segunda'], [2, 'Ter', 'Terça'], [3, 'Qua', 'Quarta'], [4, 'Qui', 'Quinta'], [5, 'Sex', 'Sexta'], [6, 'Sáb', 'Sábado'], [0, 'Dom', 'Domingo'],
];

function formulario(e: Estado, numero: number): string {
  const d = e.divisorias.find((x) => x.numero === numero);
  const v = (s: string | number | undefined) => esc(String(s ?? ''));
  const capacidade = d?.capacidade ?? 14;
  return `<h1>Divisória ${numero}</h1>
    <div class="cartao"><form id="cadastro">
      <input type="hidden" name="numero" value="${numero}">
      <p class="aviso"><span class="num">${numero}</span><span>Coloque os comprimidos na <b>divisória ${numero}</b> da caixa.
        ${d ? `<br><small>Hoje: ${v(d.remedio)} ${v(d.dosagem)}. Salvar substitui o cadastro.</small>` : ''}</span></p>
      <label>Remédio<input name="remedio" value="${v(d?.remedio)}" maxlength="40" required></label>
      <label>Dosagem<input name="dosagem" value="${v(d?.dosagem)}" placeholder="ex.: 50 mg" maxlength="20" required></label>
      <label>Horário<input name="horario" type="time" value="${v(d?.horario)}" required></label>
      <fieldset class="dias-semana"><legend>Dias da semana</legend>
        ${DIAS_FORM.map(([n, sigla, nome]) => `<label title="${nome}"><input type="checkbox" name="dias" value="${n}" aria-label="${nome}"
          ${(d?.dias ?? TODOS_OS_DIAS).includes(n) ? 'checked' : ''}><span aria-hidden="true">${sigla}</span></label>`).join('')}
      </fieldset>
      <label>Comprimidos colocados na divisória<input name="quantidade" type="number" inputmode="numeric" min="0" max="${capacidade}" step="1" value="${v(d?.quantidade ?? capacidade)}" required>
        <small>Cabem até ${capacidade}.</small></label>
      <!-- A capacidade é do formato da caixa, não algo que a família escolhe: vai escondida, com o valor de antes. -->
      <input type="hidden" name="capacidade" value="${capacidade}">
      <p id="erro-cadastro" class="selo erro" role="alert" hidden></p>
      <button class="principal">Salvar na divisória ${numero}</button>
      <button type="button" data-cancelar>Cancelar</button>
    </form></div>`;
}

function divisorias(e: Estado, editando: number | null): string {
  if (editando !== null) return formulario(e, editando);
  const vagas = Array.from({ length: TOTAL_DIVISORIAS }, (_, i) => i + 1);
  return `<h1>Divisórias</h1><div class="grade">${vagas.map((numero) => {
    const d = e.divisorias.find((x) => x.numero === numero);
    if (!d) {
      return `<div class="cartao vaga"><div class="topo"><span class="num">${numero}</span><span class="selo info">Livre</span></div>
        <small>Sem remédio cadastrado</small>
        <button class="principal" data-editar="${numero}">+ Cadastrar</button></div>`;
    }
    // Selo só quando há o que fazer (o mesmo limite do aviso de estoque no WhatsApp); com estoque bom,
    // a linha "Dá até..." já responde a pergunta que importa: quando comprar mais.
    const baixo = d.quantidade < ESTOQUE_BAIXO;
    const selo = d.quantidade === 0 ? '<span class="selo erro">Vazia</span>' : baixo ? '<span class="selo alerta">Acabando</span>' : '';
    return `<div class="cartao"><div class="topo"><span class="num">${d.numero}</span>${selo}</div>
      <b>${esc(d.remedio)}</b><small>${esc(d.dosagem)}</small><b>◷ ${esc(d.horario)}</b><small class="dias-txt">${descreverDias(d.dias)}</small>
      <div class="barra ${baixo ? 'baixa' : ''}"><i style="width:${(d.quantidade / d.capacidade) * 100}%"></i></div>
      <small>${plural(d.quantidade, 'comprimido', 'comprimidos')}</small>
      <b class="dura${baixo ? ' baixa' : ''}">${duracaoDoEstoque(e, d)}</b>
      <button class="editar" data-editar="${d.numero}" aria-label="Editar divisória ${d.numero}">Editar</button></div>`;
  }).join('')}</div>`;
}

const EVENTOS: [EventoAviso, string, string][] = [
  ['lembrete', 'Hora da dose', 'Quando o alarme da caixa começa a tocar'],
  ['tomada', 'Dose tomada', 'Quando a tampa é aberta e o remédio sai'],
  ['perdida', 'Dose perdida', `Quando passam ${TOLERANCIA_MIN} minutos sem abrir a tampa`],
  ['offline', 'Caixa sem conexão', 'Quando a caixa fica sem internet'],
];

function whatsapp(e: Estado, demo: boolean): string {
  const [selo, cor, texto] = demo
    ? ['Demonstração', 'info', 'Nenhuma mensagem é enviada no modo demonstração.']
    : e.whatsapp === 'conectado' ? ['Conectado', 'ok', 'Os avisos abaixo são enviados por WhatsApp.']
    : e.whatsapp === 'iniciando' ? ['Conectando', 'info', 'O serviço está abrindo o WhatsApp. Os avisos ficam na fila até lá.']
    // Quem lê é a família, não quem instalou: nada de terminal ou comando. O que fazer, em português.
    : e.whatsapp === 'aguardando_qr' ? ['Precisa reconectar', 'alerta', 'O WhatsApp que envia os avisos foi desconectado. Avise quem instalou a caixa para conectar de novo. Enquanto isso, os avisos ficam guardados.']
    : ['Fora do ar', 'erro', 'O envio por WhatsApp está parado. Os avisos ficam guardados por até 6 horas e saem assim que ele voltar.'];
  const fila = !demo && e.saida.length
    ? `<small>${e.saida.length} ${e.saida.length === 1 ? 'aviso aguardando' : 'avisos aguardando'} envio</small>` : '';
  return `<div class="cartao"><div class="topo"><b>WhatsApp</b><span class="selo ${cor}">${selo}</span></div>
    <small>${texto}</small>${fila ? `<br>${fila}` : ''}</div>`;
}

/** Avatar do topo do Início: é um botão que abre a conta (quem entrou e o Sair). */
function botaoConta(nome: string): string {
  return `<button class="avatar" data-conta aria-haspopup="dialog" aria-label="Conta">${esc(nome[0]?.toUpperCase() ?? '')}</button>`;
}

/** Conteúdo da janela da conta. Fica fora do #app para não fechar quando a tela redesenha. */
export function painelConta(usuario: string | null): string {
  const quem = usuario
    ? `<span class="avatar grande">${esc(usuario[0]?.toUpperCase() ?? '')}</span><small>Conectado como</small><b>${esc(usuario)}</b>`
    : `<span class="avatar grande">${icones.pilula}</span><b>Modo demonstração</b><small>Sem conta: nada sai deste navegador.</small>`;
  return `<div class="conta-corpo"><div class="quem">${quem}</div>
    ${usuario ? '<button class="botao-sair" data-sair>Sair desta conta</button>' : ''}
    <form method="dialog"><button class="fechar" autofocus>Fechar</button></form></div>`;
}

/** Tela de login: aparece antes de qualquer outra quando o app usa o servidor. */
export function telaLogin(erro: string | null): string {
  return `<section class="login">
    <div class="marca"><span class="logo">${icones.pilula}</span><h1>Dispenser</h1>
      <small>Entre com a sua conta para ver os remédios e os avisos.</small></div>
    <form id="login" class="cartao painel" novalidate>
      <label>Usuário<input name="usuario" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
      <label>Senha<span class="campo-senha"><input name="senha" type="password" autocomplete="current-password" required>
        <button type="button" data-ver-senha aria-label="Mostrar senha">Mostrar</button></span></label>
      <label class="marcar"><input type="checkbox" name="lembrar">Lembrar neste aparelho</label>
      <p id="erro-login" class="selo erro" role="alert" ${erro ? '' : 'hidden'}>${esc(erro ?? '')}</p>
      <button class="principal">Entrar</button>
    </form>
    <small class="centro">Não tem conta? Peça a quem instalou a caixa.</small>
  </section>`;
}

/**
 * "(71) ••••-0001": DDD e os 4 últimos dígitos bastam para reconhecer de quem é o número, sem deixar
 * o telefone inteiro à vista de quem olha a tela por cima do ombro. O número completo continua na central.
 */
export function mascararTelefone(t: string): string {
  let n = t.replace(/\D/g, '');
  if (n.length >= 12 && n.startsWith('55')) n = n.slice(2); // +55 do Brasil
  if (n.length < 8) return t; // curto demais para esconder sem confundir
  const fim = n.slice(-4);
  return n.length >= 10 ? `(${n.slice(0, 2)}) ••••-${fim}` : `••••-${fim}`;
}

/**
 * O que dizer quando a central aceita um pedido. Antes o app só falava quando dava erro, e a pessoa
 * ficava sem saber se o toque tinha valido. A frase diz o efeito, não a ação: "Carlos não recebe mais
 * avisos", e não "configuração salva". Recebe o estado de antes do pedido, para achar os nomes.
 */
export function confirmacao(p: Pedido, e: Estado): string {
  const nome = (id: string) => e.pessoas.find((x) => x.id === id)?.nome ?? 'A pessoa';
  switch (p.tipo) {
    case 'lembrar': return 'Pronto: a caixa vai tocar agora';
    case 'cadastrar': return `Divisória ${p.dados.numero} salva: ${p.dados.remedio}`;
    case 'adicionar_pessoa': return `${p.nome} vai receber os avisos`;
    case 'ativar_pessoa': return p.valor ? `${nome(p.pessoa)} volta a receber os avisos` : `${nome(p.pessoa)} não recebe mais avisos`;
    case 'privacidade': return p.valor ? `${nome(p.pessoa)} vai receber sem o nome do remédio` : `${nome(p.pessoa)} vai receber com o nome do remédio`;
    case 'regra': {
      const evento = EVENTOS.find(([id]) => id === p.evento)?.[1] ?? 'Aviso';
      const quem = p.quem === 'parentes' ? 'os acompanhantes' : e.pessoas.find((x) => x.proprietario)?.nome ?? 'quem toma os remédios';
      return `"${evento}" ${p.valor ? 'ligado' : 'desligado'} para ${quem}`;
    }
  }
}

/** Um interruptor de aviso: o que é, quando acontece e se está ligado para este grupo. */
function regra(e: Estado, id: EventoAviso, nome: string, desc: string, quem: 'proprietario' | 'parentes', grupo: string): string {
  return `<label class="item regra"><span class="meio"><b>${nome}</b><small>${desc}</small></span>
    <input type="checkbox" aria-label="${nome}: avisar ${esc(grupo)}" data-regra="${id}:${quem}" ${e.regras[id][quem] ? 'checked' : ''}></label>`;
}

/**
 * Avisos em português de família: "quem toma os remédios" e "acompanhantes" (um nome só, em todo
 * lugar), e o que cada um recebe em duas listas, no lugar da tabela "Proprietário | Parentes".
 * As regras continuam por grupo, como a central guarda: nada muda no contrato.
 */
function avisos(e: Estado, adicionando: boolean, demo: boolean): string {
  const dono = e.pessoas.find((p) => p.proprietario);
  const nomeDono = dono?.nome ?? 'Quem toma os remédios';
  const pessoas = e.pessoas.map((p) =>
    `<div class="item"><span class="avatar">${esc(p.nome[0] ?? '')}</span><span class="meio"><b>${esc(p.nome)}</b>
       <small>${p.proprietario ? 'Quem toma os remédios' : `Acompanhante · ${esc(p.papel)}`}</small>
       <small class="telefone" aria-label="WhatsApp terminado em ${esc(p.telefone.replace(/\D/g, '').slice(-4))}">${esc(mascararTelefone(p.telefone))}</small>
       ${p.proprietario ? '' : `<label class="marcar"><input type="checkbox" data-privado="${esc(p.id)}" ${p.privado ? 'checked' : ''}>Esconder o nome do remédio</label>`}</span>
       <input type="checkbox" aria-label="Avisar ${esc(p.nome)}" data-pessoa="${esc(p.id)}" ${p.ativo ? 'checked' : ''}></div>`).join('');
  return `<h1>Avisos</h1>${whatsapp(e, demo)}
    <h2>Quem recebe</h2><div class="cartao">${pessoas}</div>
    <div class="cartao">${adicionando
      ? `<form id="novo"><input name="nome" placeholder="Nome" required><input name="papel" placeholder="Parentesco, ex.: Filha" required><input name="telefone" type="tel" placeholder="WhatsApp com DDD, ex.: (71) 99999-0000" required>
         <label class="marcar"><input type="checkbox" name="privado">Esconder o nome do remédio nas mensagens</label><button class="principal">Salvar</button></form>`
      : '<button data-adicionar style="width:100%"><b>+ Adicionar acompanhante</b></button>'}</div>
    <h2>O que ${esc(nomeDono)} recebe</h2><div class="cartao">
      ${EVENTOS.map(([id, nome, desc]) => regra(e, id, nome, desc, 'proprietario', nomeDono)).join('')}</div>
    <h2>O que os acompanhantes recebem</h2><div class="cartao">
      ${EVENTOS.filter(([id]) => id !== 'lembrete').map(([id, nome, desc]) => regra(e, id, nome, desc, 'parentes', 'os acompanhantes')).join('')}
      <p class="nota"><small>O alarme da hora da dose vai só para ${esc(nomeDono)}. Com "Esconder o nome do remédio", o acompanhante recebe
        "a dose das 08:00" no lugar do nome: o nome do remédio é dado de saúde.</small></p></div>`;
}

const ICONES: Record<Registro['tipo'], [string, string]> = {
  tomada: ['✓', 'ok'], estoque: ['⚠', 'alerta'], perdida: ['!', 'erro'], offline: ['⚠', 'erro'],
};

function registro(r: Registro): string {
  const [icone, cor] = ICONES[r.tipo];
  return `<div class="item"><span class="avatar ${cor}">${icone}</span><span class="meio"><b>${esc(r.titulo)}</b><small>${esc(r.detalhe)}</small>
      <small style="color:var(--verde)">Avisou: ${esc(r.avisados.join(', ') || 'ninguém')}</small></span><small>${hhmm(r.em)}</small></div>`;
}

/**
 * Divide o histórico em páginas que cabem na tela, pela altura medida de cada registro: páginas de
 * tamanho variável (um registro de duas linhas ocupa mais), mas o total fica fixo e nenhuma passa da
 * tela. Um dia que começa numa página, ou que continua da anterior, ganha o título do dia.
 * Devolve o índice do primeiro registro de cada página. Puro: o main.ts mede, aqui só se conta.
 */
export function paginasPorAltura(alturas: number[], dias: string[], titulo: number, disponivel: number): number[] {
  const inicios = [0];
  let usado = 0;
  for (let i = 0; i < alturas.length; i++) {
    const comeco = i === inicios[inicios.length - 1];
    const h = alturas[i]! + (comeco || dias[i] !== dias[i - 1] ? titulo : 0);
    if (!comeco && usado + h > disponivel) {
      inicios.push(i);
      usado = alturas[i]! + titulo; // página nova sempre abre com o título do dia
    } else usado += h;
  }
  return inicios;
}

// Um cartão só, do tamanho da tela, com páginas: nada de rolar. Os dias viram títulos dentro do cartão
// (sem eles, "08:00" de hoje e de anteontem ficam iguais); um dia que continua na página seguinte
// repete o título lá, para a página fazer sentido sozinha.
function historico(e: Estado, agora: number, pagina: number, quebras: number[] | null): string {
  if (!e.historico.length) return '<h1>Histórico</h1><div class="cartao cinza">Nenhum registro ainda.</div>';
  const inicios = quebras?.length ? quebras : [0];
  const p = Math.min(Math.max(0, pagina), inicios.length - 1);
  const itens = quebras ? e.historico.slice(inicios[p], inicios[p + 1] ?? e.historico.length) : e.historico;
  const grupos = agruparPorDia(itens, agora).map((g) =>
    `<h2 class="dia-historico">${g.titulo}</h2>${g.registros.map(registro).join('')}`).join('');
  // Sem quebras (medição) o rodapé aparece mesmo assim, para a medida já contar com ele.
  const total = inicios.length;
  const paginas = quebras && total < 2 ? '' : `<div class="paginas" role="group" aria-label="Páginas do histórico">
      <button data-pagina="${p - 1}" ${p === 0 ? 'disabled' : ''} aria-label="Registros mais recentes">‹ Recentes</button>
      <span aria-live="polite">${p + 1} de ${total}</span>
      <button data-pagina="${p + 1}" ${p === total - 1 ? 'disabled' : ''} aria-label="Registros mais antigos">Antigos ›</button></div>`;
  return `<h1>Histórico</h1><div class="cartao historico">${grupos}${paginas}</div>`;
}

export function desenhar(tela: Tela, e: Estado, agora: number, ui: Interface): string {
  if (tela === 'inicio') return inicio(e, agora, ui.confirmando, ui.diaSelecionado, ui.usuario ?? null);
  if (tela === 'divisorias') return divisorias(e, ui.editando);
  if (tela === 'avisos') return avisos(e, ui.adicionando, ui.demo);
  return historico(e, agora, ui.pagina ?? 0, ui.quebras ?? null);
}
