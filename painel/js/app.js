/* Painel do CyberSentinel.
 *
 * Observa o LocalStack, transforma o que aconteceu em movimento no mapa e
 * dispara os testes pela API. A detecção continua toda na Lambda de análise:
 * aqui não há nenhuma regra de risco.
 */
(function () {
  "use strict";

  var aws = CS.aws, mapa = CS.mapa, narrador = CS.narrador, cenarios = CS.cenarios, guiado = CS.guiado, auto = CS.auto, login = CS.login;
  var FUNCOES = ["ingestao", "analise", "notificador", "consulta", "login"];
  // Eventos com origem local vêm da tela de login: o endereço é o de quem
  // clicou, visto pelo API Gateway. Os testes usam outras faixas.
  var DO_LOGIN = /^(127\.|172\.)/;

  var REGRA = { forca_bruta: "força bruta", alto_volume: "alto volume", conta_comprometida: "conta invadida", acesso_suspeito: "acesso suspeito" };
  var NIVEL = { alto: "Alto", medio: "Médio", baixo: "Baixo" };
  var TIPO = { login_falho: "senha errada", login_ok: "login aceito", requisicao: "requisição", acesso_admin: "acesso admin" };

  function $(id) { return document.getElementById(id); }
  function dormir(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function corNivel(n) { return n === "alto" ? "vermelho" : (n === "medio" ? "ambar" : "cinza"); }
  function horaDe(iso) { return new Date(iso).toLocaleTimeString("pt-BR"); }

  // ----------------------------------------------------------------- gaveta
  var abertaEm = null;

  function textoVivo(id) {
    function filaTxt(nome) {
      return aws.fila(nome).then(function (f) { return nome + "\n  esperando: " + f.esperando + "\n  em uso:    " + f.emUso; });
    }
    function arquivos(prefixo) {
      return aws.listar(prefixo).then(function (l) {
        l.sort(function (a, b) { return a.quando < b.quando ? 1 : -1; });
        return prefixo + " (" + l.length + " arquivos)\n" + l.slice(0, 4).map(function (o) { return "  " + o.chave; }).join("\n");
      });
    }
    function registro(funcao) {
      return aws.registros(funcao, Date.now() - 900000).then(function (l) {
        var uteis = l.map(function (x) { return x.message.trim(); }).filter(function (m) { return m && !/^(START|END|REPORT)/.test(m); });
        return uteis.slice(-6).join("\n\n") || "Sem registros nos últimos 15 minutos.";
      });
    }
    if (id === "fila") return filaTxt("fila-eventos");
    if (id === "erros") return filaTxt("fila-erros");
    if (id === "alertas") return filaTxt("fila-alertas");
    if (id === "s3") return Promise.all([arquivos("eventos/"), arquivos("relatorios/")]).then(function (r) { return r.join("\n\n"); });
    if (id === "dynamo") {
      return Promise.all([aws.tabela("Contadores"), aws.contagem("EventosProcessados"), aws.contagem("Incidentes")]).then(function (r) {
        r[0].sort(function (a, b) { return a.minuto < b.minuto ? 1 : -1; });
        return "Contadores (" + r[0].length + ")\n" + r[0].slice(0, 6).map(function (c) { return "  " + c.chave + " = " + c.total; }).join("\n") +
          "\n\nEventosProcessados: " + r[1] + "\nIncidentes: " + r[2];
      });
    }
    if (id === "analise") {
      return registro(id).then(function (t) {
        return "Limites por origem, em 1 minuto:\n  senhas erradas: 3 baixo, 5 médio, 10 alto\n  requisições: 100 médio, 200 alto\n" +
          "  login aceito após 5 erros: alto\n  admin de origem desconhecida: médio\n\n" + t;
      });
    }
    if (id === "login") {
      return Promise.all([aws.tabela("Usuarios"), registro(id)]).then(function (r) {
        return "Tabela Usuarios (" + r[0].length + ")\n" + r[0].slice(-4).map(function (u) {
          return "  " + u.usuario + "\n    " + String(u.senha).slice(0, 34) + "...";
        }).join("\n") + "\n\n" + r[1];
      });
    }
    if (FUNCOES.indexOf(id) >= 0) return registro(id);
    if (id === "api") return Promise.resolve("POST /events\nGET  /incidents\n\n" + cenarios.api());
    if (id === "sns") return Promise.resolve("Tópico: alertas\nAssinantes:\n  fila-alertas (SQS)\n  notificador (Lambda)");
    return Promise.resolve("http://" + location.host);
  }

  // Abrir um detalhe segura o modo automático até fechar.
  function mostrarGaveta(chave) {
    abertaEm = chave;
    $("gaveta").hidden = false;
    $("gaveta").scrollTop = 0;
    if (auto.ligado()) auto.pausar("gaveta", true);
  }

  function fechar() {
    $("gaveta").hidden = true;
    abertaEm = null;
    if (auto.ligado()) auto.pausar("gaveta", false);
  }

  function abrirIncidente(i) {
    var c = $("gaveta-corpo");
    c.innerHTML = "<h2></h2><p></p><h3>Alerta</h3><p></p><h3>Registro no DynamoDB</h3><pre></pre>";
    var p = c.querySelectorAll("p");
    c.querySelector("h2").textContent = "Incidente de " + (REGRA[i.regra] || i.regra) + ", nível " + String(NIVEL[i.nivel] || i.nivel).toLowerCase();
    p[0].textContent = "Origem " + i.origem + ": " + i.motivo + ".";
    p[1].textContent = i.alertado
      ? "Publicado no SNS às " + horaDe(i.alertado_em) + ". Sai um só alerta por incidente, mesmo que o nível suba."
      : "Não publicado: risco baixo fica apenas registrado.";
    c.querySelector("pre").textContent = JSON.stringify(i, null, 2);
    mostrarGaveta("incidente:" + i.incidente_id);
  }

  function abrir(id) {
    var f = narrador.fichas[id];
    var c = $("gaveta-corpo");
    c.innerHTML = "<h2></h2><p></p><h3>No projeto</h3><p></p><h3>Conceito</h3><p></p><h3>Agora, no LocalStack</h3><pre>Lendo...</pre>";
    var p = c.querySelectorAll("p");
    c.querySelector("h2").textContent = f[0];
    p[0].textContent = f[1];
    p[1].textContent = f[2];
    p[2].textContent = f[3];
    mostrarGaveta(id);
    textoVivo(id).then(function (t) {
      if (abertaEm === id) c.querySelector("pre").textContent = t;
    }).catch(function (e) {
      if (abertaEm === id) c.querySelector("pre").textContent = "Não deu para ler: " + e.message;
    });
  }

  $("gaveta").querySelector(".fechar").addEventListener("click", fechar);

  mapa.montar(abrir);

  // ------------------------------------------------------------------ palco
  // O palco tem a proporção da janela: nada de faixas pretas sobrando.
  function ajustar() {
    var e = Math.min(innerWidth / 1700, innerHeight / 930);
    var p = $("palco");
    p.style.width = (innerWidth / e) + "px";
    p.style.height = (innerHeight / e) + "px";
    p.style.transform = "scale(" + e + ")";
    mapa.dispor();
  }
  addEventListener("resize", ajustar);
  ajustar();

  // ----------------------------------------------- do registro ao movimento
  var cont = { painel: 0, api: 0, ingestao: 0, analise: 0, sns: 0, notificador: 0, consulta: 0 };
  function mais(id) { mapa.valor(id, ++cont[id]); return cont[id]; }

  // Cada tipo de acontecimento tem a sua fila de animação, para uma rajada
  // virar um fluxo contínuo em vez de um clarão só.
  var trilhos = {};
  function agendar(trilho, fn, intervalo) {
    var t = trilhos[trilho] || (trilhos[trilho] = { fila: [], rodando: false });
    t.fila.push(fn);
    if (t.rodando) return;
    t.rodando = true;
    (function proximo() {
      var f = t.fila.shift();
      if (!f) { t.rodando = false; return; }
      // Com muita coisa acumulada, acelera; os números continuam exatos.
      var pausa = intervalo / (1 + t.fila.length / 8);
      f(t.fila.length < 40);
      setTimeout(proximo, Math.max(45, pausa) * (mapa.lento() ? 3 : 1));
    })();
  }

  function mover(animar, fio, opcoes) {
    if (animar && !guiado.ativo()) return mapa.viajar(fio, opcoes);
    return Promise.resolve();
  }
  function narrar(tipo, detalhe) { narrador.contar(tipo, detalhe); }

  function partes(id) {
    var p = String(id || "").split("#");
    return { origem: p[0], regra: REGRA[p[1]] || p[1] || "" };
  }

  // Uma execução da análise junta as linhas entre o START e o END.
  var execucoes = {};
  var tentativas = 0, ultimaFalha = 0;

  function mostrarAnalise(x) {
    if (x.erro) {
      mapa.etapas("analise", [["erro", x.erro]]);
    } else if (x.repetido) {
      mapa.etapas("analise", [["ok", ""], ["info", "repetido, parou"]]);
    } else {
      mapa.etapas("analise", [
        ["ok", ""], ["ok", "é novo"], ["ok", ""],
        x.risco ? ["alerta", x.risco] : ["ok", "dentro do limite"],
        x.alerta ? ["erro", "alerta no SNS"] : (x.risco ? ["alerta", "gravado"] : null)
      ]);
    }
  }

  function interpretar(funcao, mensagem, stream) {
    var m;
    if (funcao === "ingestao") {
      if ((m = /aceito event_id=(\S+) tipo=(\S+) origem=(\S+)/.exec(mensagem))) {
        agendar("entrada", function (animar) {
          var conhecido = TIPO[m[2]];
          var cor = !conhecido ? "vermelho" : (m[2] === "login_falho" || m[2] === "acesso_admin" ? "ambar" : "verde");
          var nome = conhecido || "evento com defeito";
          var daTela = DO_LOGIN.test(m[3]);
          if (!daTela) {
            mais("painel");
            mapa.anotar("painel", nome, m[3], cor);
          }
          mapa.valor("api", mais("api"));
          mover(animar, daTela ? "login-api" : "painel-api", { cor: cor, rotulo: nome })
            .then(function () { return mover(animar, "api-ingestao", { cor: cor }); })
            .then(function () {
              mais("ingestao");
              mapa.anotar("ingestao", nome, "ID " + m[1].slice(0, 8), cor);
              narrar("entrada");
              mover(animar, "ingestao-s3", { cor: "azul" });
              mover(animar, "ingestao-fila", { cor: cor });
            });
        }, 330);
      }
    } else if (funcao === "analise") {
      if (/^START /.test(mensagem)) {
        execucoes[stream] = {};
        agendar("analise", function (animar) { mover(animar, "fila-analise"); }, 420);
      } else if (/^END /.test(mensagem)) {
        var x = execucoes[stream] || {};
        delete execucoes[stream];
        agendar("fim", function (animar) {
          mais("analise");
          mapa.ativar("analise", x.erro ? "vermelho" : (x.repetido ? "azul" : "verde"));
          mostrarAnalise(x);
          if (!x.erro && !x.repetido) {
            narrar("analise");
            mover(animar, "analise-dynamo", { cor: x.risco ? "ambar" : "verde" });
          }
        }, 480);
      } else if ((m = /incidente (aberto|elevado) (\S+) (?:nivel=|para )(\S+)/.exec(mensagem))) {
        var novo = m[1] === "aberto", p = partes(m[2]), nivel = m[3];
        (execucoes[stream] || {}).risco = "nível " + String(NIVEL[nivel] || nivel).toLowerCase();
        agendar("risco", function () {
          narrar(novo ? "incidente" : "elevado");
          mapa.ativar("dynamo", corNivel(nivel), 1600);
          mover(true, "analise-dynamo", { cor: corNivel(nivel), rotulo: nivel });
        }, 300);
      } else if ((m = /alerta publicado (\S+)/.exec(mensagem))) {
        (execucoes[stream] || {}).alerta = true;
        var a = partes(m[1]);
        agendar("risco", function () {
          mais("sns");
          mapa.anotar("sns", a.regra, a.origem, "vermelho");
          narrar("alerta");
          mover(true, "analise-sns", { cor: "vermelho", rotulo: "alerta" }).then(function () {
            mover(true, "sns-alertas", { cor: "vermelho" });
            mover(true, "sns-notificador", { cor: "vermelho" });
          });
        }, 500);
      } else if (/event_id \S+ repetido/.test(mensagem)) {
        (execucoes[stream] || {}).repetido = true;
        agendar("risco", function () {
          narrar("repetido");
          mapa.ativar("dynamo", "azul", 1800);
          mover(true, "analise-dynamo", { cor: "azul", rotulo: "repetido" });
        }, 500);
      } else if (/^\[ERROR\]/.test(mensagem)) {
        if (Date.now() - ultimaFalha > 55000) tentativas = 0;
        ultimaFalha = Date.now();
        var k = Math.min(3, ++tentativas);
        (execucoes[stream] || {}).erro = "falhou, " + k + " de 3";
        auto.falhou(k);
        agendar("falha", function () {
          narrar("falha", "Tentativa " + k + " de 3.");
          mapa.ativar("analise", "vermelho", 1800);
          mover(true, "fila-analise", { cor: "vermelho", rotulo: "erro " + k });
        }, 500);
      }
    } else if (funcao === "notificador") {
      if ((m = /notificador: (\S+) origem=(\S+) regra=(\S+)/.exec(mensagem))) {
        var aviso = { nivel: m[1].replace(/[^A-Za-z]/g, "").toLowerCase(), origem: m[2], regra: REGRA[m[3]] || m[3] };
        agendar("aviso", function () {
          mais("notificador");
          mapa.anotar("notificador", aviso.regra, aviso.origem, corNivel(aviso.nivel));
        }, 600);
      } else if (/relatorio em s3:/.test(mensagem)) {
        agendar("relatorio", function (animar) {
          setTimeout(function () {
            narrar("relatorio");
            mover(animar, "notificador-s3", { cor: "azul", rotulo: "relatório" });
          }, 900);
        }, 600);
      }
    } else if (funcao === "login") {
      var passos = null, fato = "";
      if (/usuario \S+ cadastrado/.test(mensagem)) {
        fato = "cadastro";
        passos = [["ok", "novo"], ["ok", "vira PBKDF2"], ["ok", "requisição"], ["ok", "201"]];
      } else if (/senha errada para/.test(mensagem)) {
        fato = "senhaErrada";
        passos = [["ok", "procurado"], ["erro", "não confere"], ["ok", "login_falho"], ["erro", "401"]];
      } else if (/ entrou \(origem/.test(mensagem)) {
        fato = "entrou";
        passos = [["ok", "encontrado"], ["ok", "confere"], ["ok", "login_ok"], ["ok", "200"]];
      }
      if (passos) {
        agendar("login", function () {
          mapa.etapas("login", passos);
          mapa.ativar("login", fato === "senhaErrada" ? "ambar" : "azul", 1200);
          narrar(fato);
        }, 400);
      }
    } else if (funcao === "consulta") {
      if (/^START /.test(mensagem)) mapa.valor("consulta", mais("consulta"));
    }
  }

  // --------------------------------------------------------------- vigiar
  var desde = Date.now() - 1500;
  var vistos = {};
  var maisRecente = {};

  function lerRegistros() {
    return Promise.all(FUNCOES.map(function (f) {
      var inicio = Math.max(desde, (maisRecente[f] || desde) - 8000);
      // O grupo de registros de cada função só existe depois do primeiro uso;
      // até lá a leitura falha e não há nada para mostrar.
      return aws.registros(f, inicio).catch(function () { return []; }).then(function (linhas) {
        linhas.sort(function (a, b) { return a.timestamp - b.timestamp; });
        linhas.forEach(function (l) {
          var chave = f + "|" + l.logStreamName + "|" + l.timestamp + "|" + l.eventId + "|" + l.message;
          if (vistos[chave]) return;
          vistos[chave] = l.timestamp;
          maisRecente[f] = Math.max(maisRecente[f] || 0, l.timestamp);
          interpretar(f, l.message, l.logStreamName);
        });
        // Só é preciso lembrar o que ainda pode voltar na próxima leitura.
        var corte = (maisRecente[f] || 0) - 20000;
        Object.keys(vistos).forEach(function (k) {
          if (k.indexOf(f + "|") === 0 && vistos[k] < corte) delete vistos[k];
        });
      });
    }));
  }

  var errosAntes = null;

  function lerFilas() {
    return Promise.all([aws.fila("fila-eventos"), aws.fila("fila-erros"), aws.fila("fila-alertas")]).then(function (r) {
      mapa.mensagens("fila", r[0].esperando, r[0].emUso);
      var erros = r[1].esperando + r[1].emUso;
      mapa.mensagens("erros", r[1].esperando, r[1].emUso);
      if (errosAntes !== null && erros > errosAntes) {
        narrar("dlq");
        tentativas = 0;
        mover(true, "fila-erros", { cor: "vermelho", rotulo: "defeito" });
      }
      errosAntes = erros;
      mapa.valor("alertas", r[2].esperando + r[2].emUso);
    });
  }


  function lerDados() {
    return Promise.all([
      aws.listar(""), aws.tabela("Contadores"), aws.contagem("EventosProcessados"), aws.contagem("Incidentes")
    ]).then(function (r) {
      var arquivos = r[0];
      mapa.valor("s3", arquivos.length);
      mapa.contadores(r[1]);
      mapa.processados(r[2]);
      totalIncidentes = r[3];
      mapa.incidentes(totalIncidentes);
    });
  }

  // ------------------------------------------------------------ incidentes
  var marcas = {};
  var primeira = true;
  var ultimaLista = "";
  var filtro = "";
  var ultimaResposta = null;
  var totalIncidentes = 0;
  var porId = {};

  function esc(v) {
    var d = document.createElement("div");
    d.textContent = v === undefined || v === null ? "" : String(v);
    return d.innerHTML.replace(/"/g, "&quot;");
  }

  function numero(id, n) {
    var b = $(id);
    if (b.textContent !== String(n)) {
      b.textContent = n;
      b.classList.remove("salta"); void b.offsetWidth; b.classList.add("salta");
    }
  }

  // Uma célula por minuto, pintada pelo pior nível daquele minuto.
  function desenhar(d) {
    ultimaResposta = d;
    var todos = d.incidentes || [], r = d.resumo || {};
    var itens = todos.filter(function (i) { return !filtro || i.nivel === filtro; });
    // A API devolve no máximo 200; o placar conta só o que veio.
    $("placar-nota").hidden = todos.length < 200;
    numero("n-alto", r.alto || 0); numero("n-medio", r.medio || 0);
    numero("n-baixo", r.baixo || 0); numero("n-alertas", d.alertados || 0);

    mapa.incidentes(totalIncidentes || todos.length);

    if (!itens.length) {
      var vazio = '<li class="vazio">' + (filtro
        ? "Nenhum incidente deste nível. Clique de novo no número para ver todos."
        : "Nenhum incidente ainda.") + "</li>";
      if (vazio !== ultimaLista) { ultimaLista = vazio; $("corpo").innerHTML = vazio; }
      primeira = false;
      return;
    }
    // Esquece as marcas de incidentes que já saíram da resposta.
    var presentes = {};
    todos.forEach(function (i) { presentes[i.incidente_id + i.nivel] = true; });
    Object.keys(marcas).forEach(function (k) { if (!presentes[k]) delete marcas[k]; });
    porId = {};
    // Só os últimos; filtrando por nível, a lista vai mais longe.
    var html = itens.slice(0, filtro ? 40 : 4).map(function (i) {
      var marca = i.incidente_id + i.nivel;
      if (!(marca in marcas)) marcas[marca] = primeira ? 0 : Date.now();
      var nova = Date.now() - marcas[marca] < 2400;
      // A API guarda o horário em UTC; aqui aparece a hora local.
      var hora = new Date(i.minuto + ":00Z").toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
      porId[i.incidente_id] = i;
      return '<li tabindex="0" data-id="' + esc(i.incidente_id) + '"' + (nova ? ' class="nova"' : "") + '>' +
        '<span class="selo" data-nivel="' + esc(i.nivel) + '">' + esc(NIVEL[i.nivel] || i.nivel) + "</span>" +
        "<strong>" + esc(REGRA[i.regra] || i.regra) + "</strong>" +
        '<em title="' + esc(hora + ", " + i.motivo) + '">' + esc(i.origem) + "</em></li>";
    }).join("");
    if (html !== ultimaLista) {
      var rolagem = $("corpo").scrollTop;
      ultimaLista = html; $("corpo").innerHTML = html;
      $("corpo").scrollTop = rolagem;
    }
    primeira = false;
  }

  function verLinha(ev) {
    var li = ev.target.closest("li[data-id]");
    if (li && porId[li.dataset.id]) abrirIncidente(porId[li.dataset.id]);
  }
  $("corpo").addEventListener("click", verLinha);
  $("corpo").addEventListener("keydown", function (ev) {
    if (ev.key === "Enter") { ev.stopPropagation(); verLinha(ev); }
  });

  // Clicar em um número do placar mostra só aquele nível.
  var niveis = document.querySelectorAll(".placar button");
  Array.prototype.forEach.call(niveis, function (b) {
    b.addEventListener("click", function () {
      filtro = filtro === b.dataset.nivel ? "" : b.dataset.nivel;
      Array.prototype.forEach.call(niveis, function (x) { x.setAttribute("aria-pressed", x.dataset.nivel === filtro); });
      if (ultimaResposta) desenhar(ultimaResposta);
    });
  });

  $("api").value = cenarios.api();
  $("api").addEventListener("change", function () { this.value = cenarios.definirApi(this.value); });

  function lerIncidentes() {
    return cenarios.incidentes().then(function (d) {
      $("luz").className = "on";
      $("estado-texto").textContent = "LocalStack no ar";
      $("api").classList.remove("erro");
      desenhar(d);
    }).catch(function () {
      $("luz").className = "off";
      $("estado-texto").textContent = "sem resposta";
      $("api").classList.add("erro");
    });
  }

  function ciclo(fn, intervalo) {
    (function volta() {
      fn().catch(function (e) { console.warn(e.message); })
        .then(function () { return dormir(intervalo); }).then(volta);
    })();
  }

  ciclo(lerRegistros, 600);
  ciclo(lerFilas, 800);
  ciclo(lerDados, 1500);
  ciclo(lerIncidentes, 2500);

  // ----------------------------------------------------------------- testes
  var caixa = $("testes");
  var ocupado = false;

  cenarios.lista.forEach(function (c, i) {
    var b = document.createElement("button");
    b.innerHTML = "<strong></strong>";
    b.querySelector("strong").textContent = c.nome;
    b.title = c.conta;
    b.dataset.id = c.id;
    b.addEventListener("click", function () { disparar(i); });
    caixa.appendChild(b);
  });

  function botaoDe(c) { return caixa.querySelector('[data-id="' + c.id + '"]'); }

  function escolhido(b) {
    Array.prototype.forEach.call(caixa.children, function (x) { x.classList.toggle("escolhido", x === b); });
  }

  function limparResultados() {
    Array.prototype.forEach.call(caixa.children, function (b, i) {
      b.classList.remove("feito", "falhou", "rodando");
      b.title = cenarios.lista[i].conta;
    });
  }

  function cena(rotulo, conta, titulo) {
    $("cena-rotulo").textContent = rotulo;
    $("cena-conta").textContent = conta;
    $("cena-titulo").textContent = titulo;
    $("cena-barra").style.width = "0";
  }

  function disparar(i) {
    var c = cenarios.lista[i], botao = caixa.children[i];
    fechar();
    if (auto.ligado()) return auto.ir(i);
    if (c.login) {
      // A tela de login é feita à mão: sai do passo a passo, se for o caso.
      modo("manual");
      escolhido(botao);
      login.mostrar(true);
      cena("Modo manual", "", c.nome);
      narrador.fixar({ titulo: "Sua vez", texto: "Cadastre um usuário, erre a senha seis vezes e depois acerte.", cor: "azul" }, 3000);
      $("login-usuario").focus({ preventScroll: true });
      return;
    }
    login.mostrar(false);
    if (guiado.ativo()) {
      escolhido(botao);
      guiado.escolher(c);
      return;
    }
    if (ocupado) return;
    ocupado = true;
    var lote = c.montar(cenarios.agoraISO());
    escolhido(botao);
    botao.classList.add("rodando");
    mapa.ativar("painel");
    narrador.fixar({ titulo: "Esperado: " + c.espera, texto: c.conta, conceito: c.conceito, cor: "verde" }, 3800);
    cena("Modo manual", "enviando " + lote.length, c.nome);
    cenarios.enviar(c, lote).then(function (a) {
      cena("Modo manual", a.length + " aceito(s)", c.nome);
    }).catch(function (e) {
      cena("Modo manual", "falhou", c.nome);
      narrador.fixar({ titulo: "Não deu para enviar", texto: e.message, cor: "vermelho" }, 6000);
    }).then(function () {
      ocupado = false;
      botao.classList.remove("rodando");
    });
  }

  login.configurar({
    enviou: function (rota, usuario) {
      mapa.anotar("painel", "POST " + rota, usuario, "azul");
      mapa.ativar("painel", "azul");
      mover(true, "painel-api", { cor: "azul", rotulo: "POST " + rota })
        .then(function () { return mover(true, "api-login", { cor: "azul" }); });
    },
    respondeu: function () { setTimeout(lerIncidentes, 2500); }
  });

  // Quem clica para digitar na tela de login assume o controle.
  $("login").addEventListener("focusin", function () {
    if (auto.ligado()) modo("manual", true);
  });

  auto.configurar({
    iniciar: function (c, passo) {
      login.mostrar(!!c.login);
      if (passo === 0) limparResultados();
      Array.prototype.forEach.call(caixa.children, function (b) { b.classList.remove("rodando"); });
      escolhido(botaoDe(c));
      botaoDe(c).classList.remove("feito", "falhou");
      botaoDe(c).classList.add("rodando");
    },
    resultado: function (c, r) {
      var b = botaoDe(c);
      b.classList.remove("rodando");
      b.classList.add(r.ok ? "feito" : "falhou");
      b.title = r.texto;
    },
    pausa: function (v) {
      $("tocar").textContent = v ? "Continuar" : "Pausar";
      $("tocar").classList.toggle("parado", v);
    }
  });

  // ------------------------------------------------------------------ modos
  var modoAtual = "";

  function modo(novo, manterLogin) {
    if (novo === modoAtual) return;
    if (!manterLogin) login.mostrar(false);
    fechar();
    auto.desligar();
    if (modoAtual === "guiado") guiado.ligar(false);
    modoAtual = novo;
    ["auto", "manual", "guiado"].forEach(function (m) { $("modo-" + m).setAttribute("aria-selected", m === novo); });
    $("transporte").hidden = novo !== "auto";
    limparResultados();
    escolhido(null);
    narrador.liberar();
    if (novo === "auto") auto.ligar();
    if (novo === "manual") {
      cena("Modo manual", "", "Escolha um teste");
      narrador.fixar({ titulo: "Você no comando", texto: "Clique em um teste ou aperte de 1 a 8. A tecla A volta ao automático.", cor: "verde" }, 2500);
    }
    if (novo === "guiado") {
      guiado.ligar(true);
      escolhido(caixa.querySelector('[data-id="forca-bruta"]'));
    }
  }

  $("modo-auto").addEventListener("click", function () { modo("auto"); });
  $("modo-manual").addEventListener("click", function () { modo("manual"); });
  $("modo-guiado").addEventListener("click", function () { modo("guiado"); });
  $("tocar").addEventListener("click", function () { auto.alternar(); });
  $("pular").addEventListener("click", function () { auto.proximo(); });
  $("guia-avancar").addEventListener("click", function () { guiado.avancar(); });
  $("guia-voltar").addEventListener("click", function () { guiado.voltar(); });

  function camera() {
    var v = mapa.lento(!mapa.lento());
    $("lento").setAttribute("aria-pressed", v);
  }
  $("lento").addEventListener("click", camera);

  // Depois de um clique de mouse o foco sai do botão; assim a barra de espaço
  // continua valendo para o modo. Quem navega pelo teclado mantém o foco.
  document.addEventListener("click", function (ev) {
    var b = ev.target.closest("button, [role=button]");
    if (b && ev.detail) b.blur();
  });

  document.addEventListener("keydown", function (ev) {
    if (ev.ctrlKey || ev.altKey || ev.metaKey || ev.target.tagName === "INPUT") return;
    var k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    // Com um botão em foco, o espaço já faz o clique dele.
    var noBotao = ev.target.tagName === "BUTTON";
    if (k === "Escape") return fechar();
    if (k === "a") return modo("auto");
    if (k === "m") return modo("manual");
    if (k === "p") return modo(modoAtual === "guiado" ? "manual" : "guiado");
    if (k === "l") return camera();
    if (auto.ligado()) {
      if (k === " " && !noBotao) { ev.preventDefault(); return auto.alternar(); }
      if (k === "ArrowRight" || k === "PageDown") { ev.preventDefault(); return auto.proximo(); }
    }
    if (guiado.ativo()) {
      if (k === "ArrowRight" || k === "PageDown" || ((k === " " || k === "Enter") && !noBotao)) { ev.preventDefault(); return guiado.avancar(); }
      if (k === "ArrowLeft" || k === "PageUp") { ev.preventDefault(); return guiado.voltar(); }
    }
    var i = "12345678".indexOf(k);
    if (k.length === 1 && i >= 0) { ev.preventDefault(); disparar(i); }
  });

  // Abre já mostrando tudo sozinho. Com ?auto=0 no endereço, começa parado
  // (para os testes automatizados e a gravação do GIF).
  modo(/[?&]auto=0\b/.test(location.search) ? "manual" : "auto");
})();
