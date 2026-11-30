/* Modo automático: roda os testes em sequência, sozinho, e conta o que está
 * acontecendo. Cada teste é de verdade: envia pela API, espera a fila esvaziar
 * e confere o resultado antes de passar ao próximo. */
window.CS = window.CS || {};

CS.auto = (function () {
  "use strict";

  var aws = CS.aws, cenarios = CS.cenarios, narrador = CS.narrador;

  var ligado = false;
  var motivosDePausa = {};
  var vez = 0;
  var passo = 0;
  var enviado = false;
  var tentativa = { n: 0, quando: 0 };
  var saida = { iniciar: function () {}, resultado: function () {}, pausa: function () {} };

  function $(id) { return document.getElementById(id); }
  function parado() { return Object.keys(motivosDePausa).length > 0; }

  var CANCELADO = {};

  /* Espera um tempo, sem contar enquanto estiver pausado. Se outro teste
     assumir, a espera é abandonada. */
  function dormir(ms, minha) {
    return new Promise(function (ok, desiste) {
      var falta = ms, antes = Date.now();
      (function volta() {
        if (minha !== vez) return desiste(CANCELADO);
        var agora = Date.now();
        if (!parado()) falta -= agora - antes;
        antes = agora;
        if (falta <= 0 && !parado()) return ok();
        setTimeout(volta, Math.max(30, Math.min(150, falta)));
      })();
    });
  }

  function vivo(minha) { if (minha !== vez) throw CANCELADO; }

  function cena(rotulo, conta, titulo, fracao) {
    $("cena-rotulo").textContent = rotulo;
    $("cena-conta").textContent = conta;
    $("cena-titulo").textContent = titulo;
    $("cena-barra").style.width = Math.round(fracao * 100) + "%";
  }

  function progresso(f) { $("cena-barra").style.width = Math.round(f * 100) + "%"; }

  function pendentes() {
    return aws.fila("fila-eventos").then(function (f) { return f.esperando + f.emUso; });
  }

  function errosGuardados() {
    return aws.fila("fila-erros").then(function (f) { return f.esperando + f.emUso; });
  }

  function doLote(lote) {
    var chaves = lote.map(function (e) { return e.origem + "|" + e.horario.slice(0, 16); });
    return cenarios.incidentes().then(function (d) {
      return d.incidentes.filter(function (i) { return chaves.indexOf(i.origem + "|" + i.minuto) >= 0; });
    });
  }

  function descartouCopia(id, lote) {
    if (id !== "repetido") return Promise.resolve(true);
    return aws.registros("analise", Date.now() - 120000).then(function (linhas) {
      var marca = "event_id " + lote[0].event_id + " repetido";
      return linhas.some(function (l) { return l.message.indexOf(marca) >= 0; });
    });
  }

  /* Compara o que apareceu com o que o teste prometeu. */
  function avaliar(id, lista, errosAntes, errosAgora, descartou) {
    if (id === "login") {
      function saiu(regra) { return lista.some(function (i) { return i.regra === regra && i.alertado; }); }
      var os2 = saiu("forca_bruta") && saiu("conta_comprometida");
      return { ok: os2, texto: os2 ? "Força bruta e conta invadida" : "Os dois incidentes ainda não apareceram" };
    }
    function tem(regra, nivel) {
      return lista.some(function (i) { return i.regra === regra && i.nivel === nivel && i.alertado; });
    }
    if (id === "normal") return { ok: !lista.length, texto: lista.length ? lista.length + " incidente(s) apareceram" : "Nenhum incidente" };
    if (id === "defeito") return { ok: errosAgora > errosAntes, texto: errosAgora > errosAntes ? "Foi para a fila de erros" : "Ainda não chegou à fila de erros" };
    var esperado = {
      "forca-bruta": ["forca_bruta", "alto", "Alto, com alerta"],
      "alto-volume": ["alto_volume", "alto", "Alto, com alerta"],
      "conta-comprometida": ["conta_comprometida", "alto", "Conta invadida: alto"],
      "acesso-suspeito": ["acesso_suspeito", "medio", "Médio, com alerta"],
      "repetido": ["acesso_suspeito", "medio", "Contou uma vez só"]
    }[id];
    var ok = tem(esperado[0], esperado[1]) && (id !== "repetido" || (lista.length === 1 && descartou));
    return { ok: ok, texto: ok ? esperado[2] : "Resultado ainda não apareceu" };
  }

  function enviar(c, lote, minha) {
    if (!c.ritmo) {
      progresso(.15);
      return cenarios.enviar(c, lote, function () { return minha === vez; });
    }
    // Um por vez, com intervalo, para dar para acompanhar cada ponto.
    return lote.reduce(function (antes, e, i) {
      return antes.then(function () {
        return i ? dormir(c.ritmo * (CS.mapa.lento() ? 2 : 1), minha) : null;
      }).then(function () {
        vivo(minha);
        progresso(.1 + .6 * (i + 1) / lote.length);
        $("cena-conta").textContent = "evento " + (i + 1) + " de " + lote.length;
        return cenarios.postar(e);
      });
    }, Promise.resolve());
  }

  function rodar(n, esperarFila) {
    var minha = ++vez;
    var total = cenarios.lista.length;
    passo = (n + total) % total;
    var c = cenarios.lista[passo];
    var rotulo = "Teste " + (passo + 1) + " de " + total;
    var lote, errosAntes = 0;
    enviado = false;
    tentativa = { n: 0, quando: 0 };

    saida.iniciar(c, passo);
    cena(rotulo, "vai começar", c.nome, 0);
    narrador.fixar({ titulo: "Esperado: " + c.espera, texto: c.conta, conceito: c.conceito, cor: "verde" }, 3800);

    function livre() {
      return pendentes().then(function (q) {
        vivo(minha);
        if (!q) return;
        $("cena-conta").textContent = q + " na fila, aguardando";
        return dormir(1500, minha).then(livre);
      });
    }

    (esperarFila ? livre() : Promise.resolve())
      .then(function () { return dormir(3800, minha); })
      .then(errosGuardados)
      .then(function (q) {
        vivo(minha);
        errosAntes = q;
        if (c.login) {
          enviado = true;
          return CS.login.roteiro({
            dormir: function (ms) { return dormir(ms * (CS.mapa.lento() ? 1.8 : 1), minha); },
            vivo: function () { vivo(minha); },
            passo: function (texto, f) { $("cena-conta").textContent = texto; progresso(f); }
          }).then(function (l) { lote = l; });
        }
        lote = c.montar(cenarios.agoraISO());
        enviado = true;
        $("cena-conta").textContent = "enviando " + lote.length;
        return enviar(c, lote, minha);
      })
      .then(function () {
        // Espera a análise terminar: fila vazia em duas leituras seguidas.
        var vazias = 0, inicio = Date.now();
        function olhar() {
          return pendentes().then(function (q) {
            vivo(minha);
            vazias = q ? 0 : vazias + 1;
            $("cena-conta").textContent = q ? q + " na fila" : "conferindo";
            if (c.id === "defeito" && q && tentativa.n) {
              // A fila devolve a mensagem 20 s depois de cada falha.
              var falta = Math.max(0, Math.round(20 - (Date.now() - tentativa.quando) / 1000));
              $("cena-conta").textContent = "falha " + tentativa.n + " de 3" +
                (falta ? ", volta em " + falta + " s" : "");
              progresso(.15 + .25 * tentativa.n - .25 * falta / 20);
            }
            if (c.id === "alto-volume") progresso(.15 + .75 * (1 - q / lote.length));
            if (vazias >= 2 || Date.now() - inicio > 360000) return;
            return dormir(c.id === "defeito" ? 900 : 1500, minha).then(olhar);
          });
        }
        return dormir(1200, minha).then(olhar);
      })
      .then(function () {
        progresso(.92);
        var limite = Date.now() + 15000;
        function conferir() {
          return Promise.all([doLote(lote), errosGuardados(), descartouCopia(c.id, lote)]).then(function (r) {
            vivo(minha);
            var res = avaliar(c.id, r[0], errosAntes, r[1], r[2]);
            if (res.ok || Date.now() > limite) return res;
            return dormir(1500, minha).then(conferir);
          });
        }
        return dormir(2500, minha).then(conferir);
      })
      .then(function (res) {
        progresso(1);
        saida.resultado(c, res);
        cena(rotulo, "concluído", c.nome, 1);
        narrador.fixar({ rotulo: res.ok ? "Deu o esperado" : "Confira", titulo: res.texto, texto: "", conceito: c.conceito, cor: res.ok ? "verde" : "ambar" }, 6000);
        return dormir(6500, minha);
      })
      .then(function () { rodar(passo + 1, true); })
      .catch(function (e) {
        if (e === CANCELADO) return;
        cena(rotulo, "sem resposta", c.nome, 0);
        narrador.fixar({ titulo: "Sem resposta do LocalStack", texto: e.message + ". Tentando de novo.", cor: "vermelho" }, 5000);
        dormir(5000, minha).then(function () { rodar(passo, true); }, function () {});
      });
  }

  function avisarPausa() { saida.pausa(parado()); }

  function pausar(motivo, v) {
    if (v) motivosDePausa[motivo] = true; else delete motivosDePausa[motivo];
    avisarPausa();
  }

  return {
    configurar: function (s) { saida = s; },
    // Ao voltar, um teste que já tinha sido enviado não é repetido.
    ligar: function () { ligado = true; motivosDePausa = {}; avisarPausa(); rodar(enviado ? passo + 1 : passo, true); },
    desligar: function () { ligado = false; vez++; motivosDePausa = {}; narrador.liberar(); },
    alternar: function () { pausar("botao", !motivosDePausa.botao); },
    pausar: pausar,
    proximo: function () { if (ligado) { delete motivosDePausa.botao; avisarPausa(); rodar(passo + 1, false); } },
    // Salta para um teste pela posição dele na lista de botões.
    ir: function (indice) { if (ligado) { delete motivosDePausa.botao; avisarPausa(); rodar(indice, false); } },
    falhou: function (n) { tentativa = { n: n, quando: Date.now() }; },
    ligado: function () { return ligado; }
  };
})();
