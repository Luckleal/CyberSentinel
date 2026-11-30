/* O mapa: as peças da arquitetura, os fios entre elas, os pontos que correm
 * por esses fios e o que cada peça mostra por dentro. As posições são
 * calculadas a partir do espaço disponível, numa grade de 6 colunas e 3
 * linhas. */
window.CS = window.CS || {};

CS.mapa = (function () {
  "use strict";

  var SVG = "http://www.w3.org/2000/svg";
  var COR = {
    verde: "#2fd675", ambar: "#e6aa3c", vermelho: "#f0654f", azul: "#5b9bf0", cinza: "#6d7076"
  };

  function feed() { return '<ul class="feed"></ul>'; }
  function numero(unidade) { return '<div class="no-vivo"><b>0</b><span>' + unidade + "</span></div>"; }
  function etapas(lista, classe) {
    return '<ul class="etapas' + (classe ? " " + classe : "") + '">' + lista.map(function (t, i) {
      return "<li><i>" + (i + 1) + "</i><span>" + t + "</span><small></small></li>";
    }).join("") + "</ul>";
  }

  // Cada peça mostra o nome, um número e, no máximo, uma coisa a mais. O
  // resto fica no detalhe, que abre com um clique.
  var NOS = {
    painel: { icone: "nginx", nome: "Painel", corpo: numero("enviados") + feed() },
    login: { icone: "aws-lambda", nome: "Lambda<br>login", corpo: etapas(["Usuário", "Senha", "Avisa", "Resposta"]) },
    api: { icone: "aws-api-gateway", nome: "API Gateway", passo: 1, corpo: numero("recebidos") },
    ingestao: { icone: "aws-lambda", nome: "Lambda<br>ingestão", passo: 2, corpo: numero("aceitos") + feed() },
    s3: { icone: "aws-s3", nome: "S3", corpo: numero("arquivos") },
    fila: { icone: "aws-sqs", nome: "SQS<br>fila-eventos", passo: 3, corpo: numero("esperando") + '<div class="blocos"></div>' },
    erros: { icone: "aws-sqs", nome: "Fila de erros", classe: "erro-no", corpo:
      numero("guardados") + '<div class="blocos" style="--cor-bloco:' + COR.vermelho + '"></div>' },
    analise: { icone: "aws-lambda", nome: "Lambda<br>análise", passo: 4, corpo:
      numero("analisados") + etapas(["Confere o evento", "ID já visto?", "Soma o contador", "Compara o limite", "Grava e alerta"], "grande") },
    sns: { icone: "aws-sns", nome: "SNS<br>alertas", passo: 5, corpo: numero("publicados") + feed() },
    alertas: { icone: "aws-sqs", nome: "SQS<br>fila-alertas", corpo: numero("alertas") },
    notificador: { icone: "aws-lambda", nome: "Lambda<br>notificador", corpo: numero("avisos") },
    consulta: { icone: "aws-lambda", nome: "Lambda consulta", passo: 6, corpo: numero("consultas") },
    dynamo: { icone: "aws-dynamodb", nome: "DynamoDB", corpo:
      '<div class="tabelas">' +
      '<div class="tab" data-tab="Contadores"><h4>Contadores</h4><div class="contador"><p><em>vazio</em></p></div></div>' +
      '<div class="tab" data-tab="EventosProcessados"><strong>0</strong><span>IDs já vistos</span></div>' +
      '<div class="tab" data-tab="Incidentes"><strong>0</strong><span>incidentes</span></div></div>' }
  };

  var IDS_FIOS = ["painel-api", "api-ingestao", "ingestao-s3", "ingestao-fila", "fila-analise", "fila-erros",
    "analise-dynamo", "analise-sns", "sns-alertas", "sns-notificador", "notificador-s3", "api-consulta",
    "consulta-dynamo", "consulta-painel", "api-login", "login-api"];

  var el = {};
  var fios = {};
  var camadaPacotes;
  var apagar = {};
  var lento = false;

  function svg(tag, attrs, pai) {
    var e = document.createElementNS(SVG, tag);
    Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    if (pai) pai.appendChild(e);
    return e;
  }

  function montar(aoClicar) {
    var base = document.getElementById("fios");
    var defs = svg("defs", {}, base);
    var ponta = svg("marker", { id: "ponta", viewBox: "0 0 10 10", refX: 8, refY: 5, markerWidth: 6, markerHeight: 6, orient: "auto" }, defs);
    svg("path", { d: "M0 0L10 5L0 10z", "class": "seta" }, ponta);

    IDS_FIOS.forEach(function (id) {
      fios[id] = svg("path", { "class": "fio" + (id === "fila-erros" ? " erro" : ""), "marker-end": "url(#ponta)" }, base);
    });
    // Os pontos passam por cima das peças, então ficam num segundo SVG.
    var cima = svg("svg", { "class": "camada" });
    document.getElementById("mapa").appendChild(cima);
    camadaPacotes = cima;

    var nos = document.getElementById("nos");
    Object.keys(NOS).forEach(function (id) {
      var n = NOS[id];
      var b = document.createElement("div");
      b.className = "no" + (n.classe ? " " + n.classe : "");
      b.setAttribute("role", "button");
      b.tabIndex = 0;
      b.dataset.no = id;
      b.innerHTML = (n.passo ? '<span class="no-passo">' + n.passo + "</span>" : "") +
        '<div class="no-cabeca"><img src="icones/' + n.icone + '.svg" alt=""><span class="no-nome">' + n.nome + "</span></div>" +
        '<div class="no-corpo">' + n.corpo + "</div>";
      b.addEventListener("click", function () { aoClicar(id); });
      b.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter") { ev.stopPropagation(); aoClicar(id); }
      });
      nos.appendChild(b);
      el[id] = b;
    });
  }

  /* Calcula posições e fios para o tamanho atual do mapa. */
  function dispor() {
    var caixa = document.getElementById("mapa");
    var W = caixa.clientWidth, H = caixa.clientHeight;
    if (!W || !H) return;
    var esq = 18, dir = 30, topo = 18, baixo = 14;
    var gx = Math.max(30, Math.min(58, W * .028)), gy = 34;
    var cw = (W - esq - dir - 5 * gx) / 6;
    var util = H - topo - baixo - 2 * gy;
    var h1 = util * .41, h2 = util * .28, h3 = util - h1 - h2;
    var y1 = topo, y2 = y1 + h1 + gy, y3 = y2 + h2 + gy;
    var alto = h1 + gy + h2;
    function x(c) { return esq + c * (cw + gx); }
    function meio(c) { return x(c) + cw / 2; }

    var pos = {
      painel: [x(0), y1, cw, h1], login: [x(0), y2, cw, h2], api: [x(1), y1, cw, alto],
      ingestao: [x(2), y1, cw, h1], s3: [x(2), y2, cw, h2],
      fila: [x(3), y1, cw, h1], erros: [x(3), y2, cw, h2],
      analise: [x(4), y1, cw, alto],
      sns: [x(5), y1, cw, h1], alertas: [x(5), y2, cw, h2],
      consulta: [x(0), y3, 2 * cw + gx, h3], dynamo: [x(2), y3, 3 * cw + 2 * gx, h3],
      notificador: [x(5), y3, cw, h3]
    };
    Object.keys(pos).forEach(function (id) {
      var p = pos[id], s = el[id].style;
      s.left = p[0] + "px"; s.top = p[1] + "px"; s.width = p[2] + "px"; s.height = p[3] + "px";
    });

    var yc = y1 + h1 / 2, ym = y2 + h2 / 2, yb = y3 + h3 / 2, fim = y2 + h2, vao = y3 - gy / 2;
    function reta(a, b) { return "M" + (x(a) + cw) + " " + yc + " H" + x(b); }
    var d = {
      "painel-api": reta(0, 1), "api-ingestao": reta(1, 2), "ingestao-fila": reta(2, 3),
      "fila-analise": reta(3, 4), "analise-sns": reta(4, 5),
      "ingestao-s3": "M" + meio(2) + " " + (y1 + h1) + " V" + y2,
      "fila-erros": "M" + meio(3) + " " + (y1 + h1) + " V" + y2,
      "sns-alertas": "M" + meio(5) + " " + (y1 + h1) + " V" + y2,
      "analise-dynamo": "M" + meio(4) + " " + fim + " V" + y3,
      "sns-notificador": "M" + (x(5) + cw) + " " + yc + " h15 V" + yb + " H" + (x(5) + cw),
      "notificador-s3": "M" + (x(5) + cw * .3) + " " + y3 + " V" + vao + " H" + (x(2) + cw * .75) + " V" + fim,
      "api-consulta": "M" + meio(1) + " " + fim + " V" + y3,
      "consulta-dynamo": "M" + (x(1) + cw) + " " + yb + " H" + x(2),
      "consulta-painel": "M" + x(0) + " " + yb + " H7 V" + yc + " H" + x(0),
      "api-login": "M" + x(1) + " " + (ym - 12) + " H" + (x(0) + cw),
      "login-api": "M" + (x(0) + cw) + " " + (ym + 12) + " H" + x(1)
    };
    Object.keys(d).forEach(function (id) { fios[id].setAttribute("d", d[id]); });
  }

  function ativar(id, cor, ms) {
    var n = el[id];
    if (!n) return;
    n.style.setProperty("--cor", COR[cor] || COR.verde);
    if (n.classList.contains("ativo")) {
      var img = n.querySelector("img");
      img.style.animation = "none"; void img.offsetWidth; img.style.animation = "";
    }
    n.classList.add("ativo");
    clearTimeout(apagar[id]);
    apagar[id] = setTimeout(function () { n.classList.remove("ativo"); }, ms || (lento ? 1600 : 800));
  }

  /* Um ponto percorre um fio e acende o destino ao chegar. */
  function viajar(fio, opcoes) {
    var caminho = fios[fio];
    if (!caminho) return Promise.resolve();
    opcoes = opcoes || {};
    var cor = COR[opcoes.cor] || COR.verde;
    var total = caminho.getTotalLength();
    var duracao = Math.max(420, Math.min(1200, total * 3.4)) * (lento ? 3 : 1);

    caminho.style.setProperty("--cor", cor);
    caminho.classList.add("vivo");
    caminho.dataset.usos = (+caminho.dataset.usos || 0) + 1;

    var cauda = [svg("circle", { r: 5, opacity: .5 }, camadaPacotes), svg("circle", { r: 3.5, opacity: .25 }, camadaPacotes)];
    cauda.forEach(function (c) { c.style.fill = cor; });
    var g = svg("g", { "class": "pacote" }, camadaPacotes);
    g.style.setProperty("--cor", cor);
    svg("circle", { r: 15, "class": "halo" }, g);
    svg("circle", { r: 7.5 }, g);
    if (opcoes.rotulo) svg("text", { y: -18, "text-anchor": "middle" }, g).textContent = opcoes.rotulo;

    // A chegada é marcada pelo relógio: com a aba escondida o navegador para
    // de desenhar, mas os números continuam andando.
    return new Promise(function (pronto) {
      var inicio = null, acabou = false;
      function quadro(t) {
        if (acabou) return;
        if (inicio === null) inicio = t;
        var p = Math.min(1, (t - inicio) / duracao);
        var s = p < .5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
        var comprimento = caminho.getTotalLength();
        var ponto = caminho.getPointAtLength(s * comprimento);
        g.setAttribute("transform", "translate(" + ponto.x + "," + ponto.y + ")");
        cauda.forEach(function (c, i) {
          var q = caminho.getPointAtLength(Math.max(0, s * comprimento - 16 * (i + 1)));
          c.setAttribute("cx", q.x); c.setAttribute("cy", q.y);
        });
        if (p < 1) requestAnimationFrame(quadro);
      }
      requestAnimationFrame(quadro);
      setTimeout(function () {
        acabou = true;
        g.remove();
        cauda.forEach(function (c) { c.remove(); });
        caminho.dataset.usos = +caminho.dataset.usos - 1;
        if (+caminho.dataset.usos <= 0) caminho.classList.remove("vivo");
        pronto();
      }, duracao + 30);
    }).then(function () {
      ativar(fio.split("-")[1], opcoes.cor);
    });
  }

  function valor(id, n) {
    var b = el[id] && el[id].querySelector(".no-vivo b");
    if (b && b.textContent !== String(n)) b.textContent = n;
  }

  function linha(titulo, detalhe, cor) {
    var li = document.createElement("li");
    li.style.setProperty("--cor", COR[cor] || COR.cinza);
    li.innerHTML = "<b></b><span></span>";
    li.querySelector("b").textContent = titulo;
    li.querySelector("span").textContent = detalhe || "";
    return li;
  }

  /* Mostra na peça a última coisa que passou por ela. */
  function anotar(id, titulo, detalhe, cor) {
    var ul = el[id].querySelector(".feed");
    ul.textContent = "";
    ul.appendChild(linha(titulo, detalhe, cor));
  }

  function piscar(alvo) {
    alvo.classList.add("pisca");
    setTimeout(function () { alvo.classList.remove("pisca"); }, 450);
  }

  /* Marca as etapas de uma função. Cada item: [estado, detalhe] ou null. */
  function marcarEtapas(id, estados) {
    var itens = el[id].querySelectorAll(".etapas li");
    Array.prototype.forEach.call(itens, function (li) { li.className = ""; li.querySelector("small").textContent = ""; });
    void el[id].offsetWidth;
    var atraso = 0;
    Array.prototype.forEach.call(itens, function (li, i) {
      var e = estados[i];
      if (!e) return;
      li.style.setProperty("--espera", (atraso++ * (lento ? .25 : .07)) + "s");
      li.className = e[0];
      li.querySelector("small").textContent = e[1] || "";
    });
  }

  function mensagens(id, esperando, emUso) {
    var caixa = el[id].querySelector(".blocos");
    var total = esperando + emUso;
    var cabem = Math.max(6, Math.floor((caixa.clientWidth - 14) / 19) * Math.floor((caixa.clientHeight - 14) / 21));
    var mostrar = Math.min(total, cabem);
    while (caixa.children.length > mostrar) caixa.lastChild.remove();
    while (caixa.children.length < mostrar) caixa.appendChild(document.createElement("i"));
    Array.prototype.forEach.call(caixa.children, function (b, i) {
      b.className = i >= esperando ? "voando" : "";
    });
    valor(id, total);
  }

  var LIMIAR = {
    forca_bruta: { nome: "erros", max: 10, marcas: [5, 10] },
    alto_volume: { nome: "pedidos", max: 200, marcas: [100, 200] }
  };

  function limpo(t) { return String(t).replace(/[<>&"]/g, ""); }
  function tab(nome) { return el.dynamo.querySelector('[data-tab="' + nome + '"]'); }

  var ultimoContador = "";

  /* Os contadores mais recentes e mais perto de estourar. */
  function contadores(itens) {
    var bons = itens.filter(function (i) { return LIMIAR[i.regra]; });
    bons.sort(function (a, b) {
      if (a.minuto !== b.minuto) return a.minuto < b.minuto ? 1 : -1;
      return b.total / LIMIAR[b.regra].marcas[0] - a.total / LIMIAR[a.regra].marcas[0];
    });
    var html = bons.slice(0, 2).map(function (i) {
      var l = LIMIAR[i.regra];
      var cor = i.total >= l.marcas[1] ? COR.vermelho : (i.total >= l.marcas[0] ? COR.ambar : COR.verde);
      return "<p><span>" + limpo(i.origem) + " <em>" + l.nome + '</em></span><b style="color:' + cor + '">' + (+i.total) + "/" + l.max + "</b></p>" +
        '<div class="barra"><i style="width:' + Math.min(100, i.total / l.max * 100) + "%;background:" + cor + '"></i>' +
        '<u style="left:' + (l.marcas[0] / l.max * 100) + '%"></u></div>';
    }).join("") || "<p><em>vazio</em></p>";
    if (html !== ultimoContador) {
      ultimoContador = html;
      var t = tab("Contadores");
      t.querySelector(".contador").innerHTML = html;
      piscar(t);
    }
  }

  function contagemDe(nome, n) {
    var t = tab(nome);
    var b = t.querySelector("strong");
    if (b.textContent !== String(n)) { b.textContent = n; piscar(t); }
  }
  function processados(n) { contagemDe("EventosProcessados", n); }
  function incidentes(total) { contagemDe("Incidentes", total); }

  function focar(nos) {
    var mapa = document.getElementById("mapa");
    mapa.classList.toggle("focando", !!nos);
    Object.keys(el).forEach(function (id) {
      el[id].classList.toggle("foco", !!nos && nos.indexOf(id) >= 0);
    });
  }

  return {
    montar: montar, dispor: dispor, viajar: viajar, ativar: ativar, valor: valor, anotar: anotar,
    etapas: marcarEtapas, mensagens: mensagens,
    contadores: contadores, processados: processados, incidentes: incidentes, focar: focar,
    lento: function (v) { if (v !== undefined) lento = v; return lento; }
  };
})();
