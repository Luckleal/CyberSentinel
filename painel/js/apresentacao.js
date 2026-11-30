/* Apresentação com o simulador junto.
 *
 *   setas, espaço ou clique   passar os slides
 *   Enter                     no slide dos testes, mostrar o sistema ao vivo
 *   1 a 8                     rodar um teste qualquer no simulador
 *   V                         ver o simulador sem rodar nada
 *   S ou Esc                  voltar aos slides (dentro do simulador)
 *   M                         menu com todos os slides
 *   F                         tela cheia
 *
 * Com ?semanim no endereço os slides entram parados.
 */
(function () {
  "use strict";

  // A ordem é a das teclas 1 a 8 do painel.
  var TESTES = [
    ["login", "Login real"], ["normal", "Tráfego normal"], ["forca-bruta", "Força bruta"],
    ["conta-comprometida", "Conta invadida"], ["acesso-suspeito", "Acesso suspeito"],
    ["repetido", "Repetição"], ["defeito", "Falha na análise"], ["alto-volume", "Alto volume"]
  ];
  // O sistema ao vivo entra uma vez, no fim: no slide dos testes. Ele abre no
  // login real; os outros testes são escolhidos lá dentro.
  var AO_VIVO = { demo: "login" };

  function pendente(id) {
    var teste = AO_VIVO[id];
    return teste && !feitos[teste] ? teste : null;
  }

  var palco = document.getElementById("ap-palco");
  var alvo = document.getElementById("ap-slide");
  var botoes = document.getElementById("ap-aovivo");
  var simulador = document.getElementById("ap-simulador");
  var barra = document.querySelector("#ap-barra i");
  var menu = document.getElementById("ap-menu");

  var slides = [];   // {id, secao}
  var atual = 0;
  var feitos = {};

  // ------------------------------------------------------------- conectores
  var NS = "http://www.w3.org/2000/svg";

  function caminho(d, atributos) {
    var p = document.createElementNS(NS, "path");
    p.setAttribute("d", d);
    Object.keys(atributos).forEach(function (k) { p.setAttribute(k, atributos[k]); });
    return p;
  }

  // Ponta de seta em `fim`, vinda da direção de `antes`.
  function ponta(fim, antes, cor, largura) {
    var a = Math.atan2(fim[1] - antes[1], fim[0] - antes[0]);
    var c = largura * 4, m = largura * 2.4;
    var bx = fim[0] - c * Math.cos(a), by = fim[1] - c * Math.sin(a);
    return caminho("M" + fim.join(" ") +
      "L" + (bx - m * Math.sin(a)) + " " + (by + m * Math.cos(a)) +
      "L" + (bx + m * Math.sin(a)) + " " + (by - m * Math.cos(a)) + "Z", { fill: cor });
  }

  /* Os <x-connector> são do formato do slide online; aqui viram SVG. */
  function ligar(secao) {
    Array.prototype.forEach.call(secao.querySelectorAll("x-connector"), function (c) {
      var largura = parseFloat(c.style.borderWidth) || 2;
      var cor = getComputedStyle(c).color;
      var pontas = c.getAttribute("head") || "end";
      var comCoordenadas = c.hasAttribute("x1");
      var pts;
      if (comCoordenadas) {
        var x1 = +c.getAttribute("x1"), y1 = +c.getAttribute("y1");
        var x2 = +c.getAttribute("x2"), y2 = +c.getAttribute("y2");
        var rota = c.getAttribute("route");
        pts = rota === "hv" ? [[x1, y1], [x2, y1], [x2, y2]]
            : rota === "vh" ? [[x1, y1], [x1, y2], [x2, y2]]
            : [[x1, y1], [x2, y2]];
      } else {
        // Sem coordenadas: uma seta deitada dentro do espaço do elemento.
        pts = [[0, c.offsetHeight / 2], [c.offsetWidth, c.offsetHeight / 2]];
      }
      var svg = document.createElementNS(NS, "svg");
      svg.setAttribute("class", "ap-fio");
      svg.setAttribute("width", 1);
      svg.setAttribute("height", 1);
      var linha = { fill: "none", stroke: cor, "stroke-width": largura };
      if (c.style.borderStyle === "dashed") linha["stroke-dasharray"] = largura * 3 + " " + largura * 2;
      svg.appendChild(caminho("M" + pts.map(function (p) { return p.join(" "); }).join("L"), linha));
      var n = pts.length;
      if (pontas === "end" || pontas === "both") svg.appendChild(ponta(pts[n - 1], pts[n - 2], cor, largura));
      if (pontas === "both") svg.appendChild(ponta(pts[0], pts[1], cor, largura));
      c.fio = svg;  // a animação desenha a seta a partir daqui
      // Com coordenadas, o desenho vale no sistema do pai (a seção ou a div).
      (comCoordenadas ? c.parentNode : c).appendChild(svg);
    });
  }

  // ----------------------------------------------------------------- slides
  function mostrar(n) {
    if (!slides.length) return;
    n = Math.max(0, Math.min(slides.length - 1, n));
    var velha = alvo.lastElementChild;
    if (velha && n === atual) return;
    var sentido = velha ? (n > atual ? 1 : -1) : 0;
    atual = n;
    var s = slides[atual];
    var secao = s.secao.cloneNode(true);
    // O slide anterior fica por baixo enquanto o novo entra.
    while (alvo.children.length > 1) alvo.firstElementChild.remove();
    alvo.appendChild(secao);
    ligar(secao);
    CS.anima.entrar(secao, s.id, sentido);
    if (velha) {
      if (CS.anima.ligada) setTimeout(function () { velha.remove(); }, 450);
      else velha.remove();
    }
    palco.classList.toggle("ap-escuro", secao.classList.contains("ink"));
    palco.classList.toggle("ap-amarelo", secao.classList.contains("sig"));
    // a barra chega ao fim no encerramento; os de reserva não contam
    var ultimo = slides.map(function (x) { return x.id; }).indexOf("fim");
    barra.style.width = Math.min(1, (atual + 1) / (ultimo + 1)) * 100 + "%";
    desenharBotoes();
    history.replaceState(null, "", "#" + (atual + 1));
  }

  function desenharBotoes() {
    botoes.textContent = "";
    var teste = AO_VIVO[slides[atual].id];
    if (!teste) return;
    var b = document.createElement("button");
    b.type = "button";
    b.textContent = feitos[teste] ? "Abrir o sistema de novo" : "Mostrar o sistema ao vivo";
    if (feitos[teste]) b.className = "ap-feito";
    else {
      var tecla = document.createElement("kbd");
      tecla.textContent = "Enter";
      b.appendChild(tecla);
    }
    b.addEventListener("click", function (ev) { ev.stopPropagation(); b.blur(); demonstrar(teste); });
    botoes.appendChild(b);
    if (feitos[teste]) {
      var segue = document.createElement("span");
      segue.textContent = "Seta para o próximo slide";
      botoes.appendChild(segue);
    }
  }

  // ------------------------------------------------------------------- menu
  // Três slides para cada um; depois do encerramento ficam os de reserva.
  var QUEM = { cover: "Jonas", ideia: "Jonas", fluxo: "Jonas", servicos: "Lucas", localstack: "Lucas", falhas: "Lucas",
    regras: "Igor", seguranca: "Igor", demo: "Igor", fim: "Todos" };
  function quem(i) { return QUEM[slides[i].id] || "reserva"; }

  function montarMenu() {
    var lista = menu.querySelector("ol");
    slides.forEach(function (s, i) {
      var h = s.secao.querySelector("h2");
      var nome = s.id === "cover" ? "Capa" : s.id === "fim" ? "Encerramento" : h.textContent;
      var b = document.createElement("button");
      b.type = "button";
      [["small", i + 1], ["span", nome], ["em", quem(i)]].forEach(function (par) {
        var e = document.createElement(par[0]);
        e.textContent = par[1];
        b.appendChild(e);
      });
      b.addEventListener("click", function (ev) { ev.stopPropagation(); fecharMenu(); mostrar(i); });
      var li = document.createElement("li");
      li.appendChild(b);
      lista.appendChild(li);
    });
  }
  function abrirMenu() {
    var lista = menu.querySelectorAll("button");
    Array.prototype.forEach.call(lista, function (b, i) { b.classList.toggle("ap-atual", i === atual); });
    menu.hidden = false;
    lista[atual].focus();
  }
  function fecharMenu() {
    menu.hidden = true;
    if (document.activeElement) document.activeElement.blur();
  }
  menu.addEventListener("click", fecharMenu);

  function carregar() {
    function texto(arquivo) {
      return fetch(arquivo, { cache: "no-cache" }).then(function (r) {
        if (!r.ok) throw new Error(arquivo + ": " + r.status);
        return r.text();
      });
    }
    return texto("slides/deck.json").then(JSON.parse).then(function (deck) {
      return Promise.all(deck.order.map(function (id) {
        return texto("slides/" + id + ".html").then(function (html) {
          var doc = new DOMParser().parseFromString(html, "text/html");
          return { id: id, secao: document.importNode(doc.querySelector("section"), true) };
        });
      }));
    });
  }

  // -------------------------------------------------------------- simulador
  /* Pronto quando o painel de dentro já montou os botões de teste. */
  var pronto = new Promise(function (ok) {
    (function olhar() {
      var doc = simulador.contentDocument;
      if (doc && doc.readyState === "complete" && doc.querySelector("#testes [data-id]")) return ok(doc);
      setTimeout(olhar, 100);
    })();
  });

  function aoVivo() { return document.body.classList.contains("ap-ao-vivo"); }

  function abrir() {
    document.body.classList.add("ap-ao-vivo");
    simulador.contentWindow.focus();
  }

  function voltar() {
    document.body.classList.remove("ap-ao-vivo");
    if (simulador.contentDocument.activeElement) simulador.contentDocument.activeElement.blur();
    window.focus();
    desenharBotoes();
  }

  function demonstrar(id) {
    pronto.then(function (doc) {
      abrir();
      doc.getElementById("modo-manual").click();
      doc.querySelector('#testes [data-id="' + id + '"]').click();
      feitos[id] = true;
    });
  }

  function telaCheia() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(function () {});
  }

  // Dentro do simulador as teclas são dele; S, Esc e F são da apresentação.
  pronto.then(function (doc) {
    var b = doc.createElement("button");
    b.type = "button";
    b.className = "chave";
    b.textContent = "Voltar aos slides (S)";
    b.addEventListener("click", voltar);
    doc.querySelector(".topo .estado").prepend(b);

    doc.addEventListener("keydown", function (ev) {
      if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
      var digitando = ev.target.tagName === "INPUT";
      var gaveta = !doc.getElementById("gaveta").hidden;
      var k = ev.key.toLowerCase();
      if ((k === "escape" && !gaveta) || (!digitando && k === "s")) {
        ev.preventDefault(); ev.stopPropagation(); voltar();
      } else if (!digitando && k === "f") {
        ev.preventDefault(); telaCheia();
      }
    }, true);
  });

  // -------------------------------------------------------- teclas e escala
  document.addEventListener("keydown", function (ev) {
    if (ev.ctrlKey || ev.altKey || ev.metaKey || !slides.length) return;
    var k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    if (aoVivo()) {
      if (k === "s" || k === "Escape") voltar();
      return;
    }
    if (!menu.hidden) {
      if (k === "m" || k === "Escape") { ev.preventDefault(); fecharMenu(); }
      return;
    }
    if (k === "m") { ev.preventDefault(); return abrirMenu(); }
    var noBotao = ev.target.tagName === "BUTTON";
    if (k === "ArrowRight" || k === "ArrowDown" || k === "PageDown" || (k === " " && !noBotao)) { ev.preventDefault(); return mostrar(atual + 1); }
    if (k === "ArrowLeft" || k === "ArrowUp" || k === "PageUp" || k === "Backspace") { ev.preventDefault(); return mostrar(atual - 1); }
    if (k === "Home") return mostrar(0);
    if (k === "End") return mostrar(slides.length - 1);
    if (k === "f") return telaCheia();
    if (k === "v") { ev.preventDefault(); return pronto.then(abrir); }
    if (k === "Enter" && !noBotao) {
      // Feitos todos, o Enter não repete nada sem querer: para repetir, clique.
      var proximo = pendente(slides[atual].id);
      if (proximo) { ev.preventDefault(); demonstrar(proximo); }
      return;
    }
    var i = "12345678".indexOf(k);
    if (k.length === 1 && i >= 0) { ev.preventDefault(); demonstrar(TESTES[i][0]); }
  });

  palco.addEventListener("click", function () { mostrar(atual + 1); });

  function escalar() {
    var e = Math.min(innerWidth / 1920, innerHeight / 1080);
    palco.style.transform = "translate(" + (innerWidth - 1920 * e) / 2 + "px," +
      (innerHeight - 1080 * e) / 2 + "px) scale(" + e + ")";
  }
  addEventListener("resize", escalar);
  escalar();

  carregar().then(function (l) {
    slides = l;
    montarMenu();
    mostrar((parseInt(location.hash.slice(1), 10) || 1) - 1);
  }).catch(function (e) {
    alvo.textContent = "Não deu para abrir os slides: " + e.message;
    alvo.style.cssText = "color:#fff;font:32px Arial;padding:128px";
  });
})();
