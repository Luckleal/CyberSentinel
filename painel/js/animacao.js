/* O movimento dos slides: cada um entra na ordem em que se explica.
 *
 * Nada aqui muda o desenho. As animações partem de "escondido" e terminam no
 * estilo do próprio slide, então com ?semanim fica tudo igual, só que parado.
 */
window.CS = window.CS || {};

CS.anima = (function () {
  "use strict";

  var ligada = !/[?&]semanim\b/.test(location.search);
  var CURVA = "cubic-bezier(.2,.7,.2,1)";
  var MOLA = "cubic-bezier(.2,1.5,.4,1)";

  function todos(raiz, seletor) { return Array.prototype.slice.call(raiz.querySelectorAll(seletor)); }
  function filhos(el) { return el ? Array.prototype.slice.call(el.children) : []; }

  // ------------------------------------------------------------- movimentos
  function de(el, inicio, atraso, dur, curva) {
    if (!el) return;
    var fim = {};
    Object.keys(inicio).forEach(function (k) {
      fim[k] = k === "opacity" ? 1 : k === "scale" ? "1" : k === "translate" ? "0px 0px" : "inset(0 0 0 0)";
    });
    el.animate([inicio, fim], { duration: dur || 650, delay: atraso || 0, easing: curva || CURVA, fill: "backwards" });
  }
  function aparece(el, d) { de(el, { opacity: 0 }, d, 500); }
  function sobe(el, d) { de(el, { opacity: 0, translate: "0px 34px" }, d); }
  function daEsquerda(el, d) { de(el, { opacity: 0, translate: "-70px 0px" }, d); }
  function daDireita(el, d) { de(el, { opacity: 0, translate: "70px 0px" }, d); }
  function salta(el, d) { de(el, { opacity: 0, scale: ".7" }, d, 560, MOLA); }
  function emFila(lista, mov, inicio, passo) {
    lista.forEach(function (el, i) { mov(el, inicio + i * passo); });
  }

  /* Quebra o texto em palavras (ou letras) para entrarem uma a uma. */
  function partir(el, porLetra) {
    var pecas = [];
    (function andar(no) {
      Array.prototype.slice.call(no.childNodes).forEach(function (c) {
        if (c.nodeType === 1) return andar(c);
        if (c.nodeType !== 3) return;
        var f = document.createDocumentFragment();
        c.textContent.split(porLetra ? "" : /(\s+)/).forEach(function (p) {
          if (!p) return;
          if (/^\s+$/.test(p)) return f.appendChild(document.createTextNode(p));
          var s = document.createElement("span");
          s.style.display = "inline-block";
          s.textContent = p;
          pecas.push(s);
          f.appendChild(s);
        });
        no.replaceChild(f, c);
      });
    })(el);
    return pecas;
  }
  function titulo(el, d, porLetra) {
    if (!el) return;
    emFila(partir(el, porLetra), function (p, atraso) {
      de(p, { opacity: 0, translate: "0px .55em" }, atraso, 620);
    }, d, porLetra ? 55 : 70);
  }

  /* Número que sobe até o valor do slide. */
  function contar(el, atraso, dur) {
    if (!el || !/^\d+$/.test(el.textContent.trim())) return;
    var final = el.textContent, alvo = parseInt(final, 10), t0 = null;
    el.textContent = "0";
    setTimeout(function () {
      requestAnimationFrame(function passo(t) {
        if (t0 === null) t0 = t;
        var p = Math.min((t - t0) / dur, 1);
        el.textContent = p === 1 ? final : String(Math.round(alvo * (1 - Math.pow(1 - p, 3))));
        if (p < 1 && el.isConnected) requestAnimationFrame(passo);
      });
    }, atraso);
    // Garante o valor certo mesmo se a aba estiver escondida.
    setTimeout(function () { el.textContent = final; }, atraso + dur + 300);
  }

  /* Seta que se desenha da origem ao destino (usa o SVG criado na ligação). */
  function desenha(conector, d, dur) {
    var svg = conector && conector.fio;
    if (!svg) return;
    var partes = svg.querySelectorAll("path"), linha = partes[0];
    if (linha.getAttribute("stroke-dasharray")) return aparece(svg, d);
    var c = linha.getTotalLength();
    linha.animate([{ strokeDasharray: c + " " + c, strokeDashoffset: c },
                   { strokeDasharray: c + " " + c, strokeDashoffset: 0 }],
      { duration: dur || 320, delay: d, easing: "ease-in-out", fill: "backwards" });
    // sem comprimento ainda desenhado a ponta de linha apareceria como um ponto
    de(linha, { opacity: 0 }, d, 1);
    for (var i = 1; i < partes.length; i++) de(partes[i], { opacity: 0 }, d + (dur || 320) * .8, 160);
  }

  /* Caixas e setas de um fluxo, na ordem em que aparecem. */
  function fluxo(el, d, passo) {
    filhos(el).forEach(function (x, i) {
      if (x.tagName === "X-CONNECTOR") desenha(x, d + i * passo);
      else sobe(x, d + i * passo);
    });
  }

  // ----------------------------------------------------------------- slides
  var SLIDES = {
    cover: function (s) {
      var h = todos(s, "h1");
      titulo(h[0], 150, true);
      titulo(h[1], 480, true);
      emFila(todos(s, "p.t, p.k"), sobe, 1100, 220);
      de(s.querySelector("x-shape"), { clipPath: "inset(0 0 100% 0)" }, 0, 900);
    },
    ideia: function (s) {
      emFila(todos(s, ".card"), sobe, 700, 320);
    },
    arquitetura: function (s) {
      var caixas = todos(s, ".nd"), setas = todos(s, "x-connector");
      var host = s.querySelector(".host");
      aparece(host.parentNode, 200);
      // [caixa ou seta, índice, quando] — segue os números do desenho
      [["c", 0, 450], ["c", 11, 550], ["s", 1, 750], ["c", 1, 950], ["s", 0, 1050],
       ["s", 2, 1250], ["c", 2, 1450], ["s", 6, 1650], ["c", 6, 1850],
       ["s", 3, 1700], ["c", 3, 1900], ["s", 7, 2100], ["c", 7, 2300],
       ["s", 4, 2200], ["c", 4, 2400], ["s", 8, 2600], ["c", 8, 2800],
       ["s", 5, 2700], ["c", 5, 2900], ["s", 9, 3100], ["c", 9, 3300],
       ["s", 10, 3400], ["c", 10, 3650], ["s", 11, 3900]
      ].forEach(function (p) {
        if (p[0] === "c") salta(caixas[p[1]], p[2]);
        else desenha(setas[p[1]], p[2]);
      });
      // Depois de montado, um "evento" percorre o caminho principal sem parar.
      // Fica atrás das caixas: só aparece nos trechos entre elas.
      var evento = document.createElement("i");
      evento.className = "ap-evento";
      host.insertBefore(evento, host.firstChild);
      evento.animate([{ translate: "150px 0px", opacity: 1 }, { translate: "1530px 0px", opacity: 1 }],
        { duration: 3800, delay: 4400, iterations: Infinity, easing: "linear" });
    },
    fluxo: function (s) {
      emFila(todos(s, ".card"), sobe, 600, 480);
      emFila(todos(s, ".card .big"), salta, 760, 480);
    },
    servicos: function (s) {
      emFila(todos(s, ".card"), daEsquerda, 550, 200);
    },
    localstack: function (s) {
      var painel = s.querySelector("h2 + .row > div");
      de(painel, { clipPath: "inset(0 100% 0 0)" }, 350, 800);
      contar(s.querySelector(".big"), 800, 1400);
      emFila(todos(s, ".card"), daDireita, 900, 260);
    },
    compose: function (s) {
      var grandes = todos(s, ".row > .card");
      daEsquerda(grandes[0], 500);
      daDireita(grandes[1], 700);
      contar(grandes[0].querySelector(".big"), 800, 1100);
      contar(grandes[1].querySelector(".big"), 1000, 1100);
      emFila(todos(s, ".card").filter(function (c) { return grandes.indexOf(c) < 0; }), sobe, 1500, 220);
    },
    limites: function (s) {
      var celulas = filhos(s.querySelector("h2 + div"));
      de(celulas[2], { clipPath: "inset(0 0 100% 0)" }, 300, 600);
      celulas.forEach(function (c, i) {
        var linha = Math.floor(i / 3), coluna = i % 3;
        // o que muda no gratuito entra por último, depois da comparação
        if (linha === 0) return aparece(c, 500);
        (coluna === 2 ? daDireita : sobe)(c, 200 + linha * 650 + coluna * 220);
      });
    },
    mensageria: function (s) {
      var cartoes = todos(s, ".card");
      cartoes.forEach(function (c, i) {
        var base = 500 + i * 1500;
        sobe(c, base);
        fluxo(c.querySelector(".flow"), base + 350, 260);
        aparece(c.querySelector("p.s"), base + 1600);
      });
    },
    falhas: function (s) {
      var linhas = todos(s, "h2 ~ .row"), fluxos = todos(s, ".flow");
      sobe(linhas[0], 450);
      fluxo(fluxos[0], 650, 240);
      var erro = fluxos[0].lastElementChild;
      erro.animate([{ scale: "1" }, { scale: "1.06" }, { scale: "1" }], { duration: 600, delay: 2700 });
      sobe(linhas[1], 2600);
      fluxo(fluxos[1], 2800, 240);
    },
    regras: function (s) {
      var linhas = todos(s, ".card");
      aparece(linhas[0] && linhas[0].previousElementSibling, 400);
      linhas.forEach(function (l, i) {
        var d = 600 + i * 380;
        daEsquerda(l, d);
        todos(l, ".big").forEach(function (n, j) {
          salta(n, d + 300 + j * 150);
          contar(n, d + 300 + j * 150, 700);
        });
      });
      sobe(s.querySelector(".note"), 2400);
    },
    dados: function (s) {
      emFila(todos(s, ".card"), daEsquerda, 550, 260);
      daDireita(s.querySelector(".code"), 900);
      emFila(todos(s, ".code .row"), aparece, 1400, 240);
    },
    conceitos: function (s) {
      emFila(todos(s, ".card"), salta, 500, 170);
    },
    seguranca: function (s) {
      var cartao = s.querySelector(".card");
      daDireita(cartao, 700);
      emFila(filhos(cartao), sobe, 1100, 360);
      // os limites do plano gratuito chegam depois do que fizemos
      var limites = s.querySelector("h2 + div");
      sobe(limites, 2600);
      emFila(filhos(limites).slice(1), daEsquerda, 2900, 300);
    },
    demo: function (s) {
      todos(s, ".card").forEach(function (l, i) {
        var d = 550 + i * 260;
        daEsquerda(l, d);
        // o resultado chega depois do teste
        salta(l.lastElementChild, d + 360);
      });
    },
    fim: function (s) {
      titulo(s.querySelector("h1"), 150, true);
      sobe(s.querySelector("p.k"), 900);
      de(s.querySelector("x-shape"), { clipPath: "inset(0 0 100% 0)" }, 0, 900);
    }
  };

  /* Monta a entrada do slide que acabou de ir para a tela. `sentido` é 1 para
     a frente, -1 para trás e 0 na primeira vez. */
  function entrar(secao, id, sentido) {
    if (!ligada) return;
    de(secao, { opacity: 0, translate: (sentido || 0) * 60 + "px 0px" }, 0, 420);
    aparece(secao.querySelector(".loc"), 100);
    titulo(secao.querySelector("h2"), 150);
    aparece(secao.querySelector(".pg"), 600);
    // Um erro numa animação nunca pode deixar o slide sem aparecer.
    try { if (SLIDES[id]) SLIDES[id](secao); } catch (e) { console.warn("animação do slide " + id, e); }
  }

  return { entrar: entrar, ligada: ligada };
})();
