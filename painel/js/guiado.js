/* Modo passo a passo, para explicar na apresentação.
 *
 * Roda um teste de verdade e revela um passo por vez. Cada passo acende as
 * peças envolvidas, move os pontos e mostra a prova lida do LocalStack.
 */
window.CS = window.CS || {};

CS.guiado = (function () {
  "use strict";

  var aws = CS.aws, mapa = CS.mapa;
  var ativo = false;
  var cenario = null, lote = [], aceitos = [], indice = 0, passos = [];
  var rodada = 0, repeticao = null;

  function $(id) { return document.getElementById(id); }
  function dormir(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function bonito(o) { return JSON.stringify(o, null, 2); }

  /* Pergunta até a resposta aparecer. A análise é assíncrona: o resultado
     demora um instante (consistência eventual). */
  function esperar(fn, ok, limite, minha) {
    var ate = Date.now() + limite;
    function tentar() {
      return fn().then(function (r) {
        if (ok(r) || Date.now() > ate || minha !== rodada) return r;
        return dormir(900).then(tentar);
      });
    }
    return tentar();
  }

  function origem() { return lote[0].origem; }
  function meusIncidentes() {
    var origens = lote.map(function (e) { return e.origem + "|" + e.horario.slice(0, 16); });
    return CS.cenarios.incidentes().then(function (d) {
      return d.incidentes.filter(function (i) { return origens.indexOf(i.origem + "|" + i.minuto) >= 0; });
    });
  }

  function montarPassos(id) {
    var defeito = id === "defeito", repetido = id === "repetido", normal = id === "normal";
    var n = lote.length;

    var lista = [
      {
        passo: "", titulo: cenario.nome,
        texto: "Vamos mandar " + n + (n > 1 ? " eventos" : " evento") + " de verdade para o sistema. Resultado esperado: " + cenario.espera + ".",
        foco: ["painel"], prova: function () {
          return Promise.resolve("Primeiro evento do teste:\n\n" + bonito(lote[0]));
        }
      },
      {
        passo: "1", titulo: "Entrada", conceito: "API Gateway",
        texto: "O painel manda o evento para a API. O API Gateway é a porta de entrada da nuvem.",
        foco: ["painel", "api"], fios: [["painel-api", "verde"], ["api-ingestao", "verde"]],
        prova: function () {
          return Promise.resolve("POST " + CS.cenarios.api() + "/events\n\nResposta 202 (aceito): " + aceitos.length + " evento(s)\n\n" + bonito(aceitos[0]));
        }
      },
      {
        passo: "2", titulo: "Ingestão", conceito: "Serverless e S3",
        texto: "Uma Lambda guarda o evento original no S3, coloca na fila e já responde. Ela não espera a análise.",
        foco: ["ingestao", "s3"], fios: [["api-ingestao", "verde"], ["ingestao-s3", "azul"]],
        prova: function () {
          return aws.objeto(aceitos[0].s3).then(function (t) {
            return "Arquivo guardado no S3:\n" + aceitos[0].s3 + "\n\n" + bonito(JSON.parse(t));
          });
        }
      },
      {
        passo: "3", titulo: "Fila", conceito: "Desacoplamento",
        texto: "A SQS segura o evento até a análise estar pronta. Se a análise ficar lenta, a entrada continua recebendo.",
        foco: ["ingestao", "fila"], fios: [["ingestao-fila", "verde"]],
        prova: function () {
          return aws.fila("fila-eventos").then(function (f) {
            return "fila-eventos agora:\n\n  esperando:    " + f.esperando + "\n  em análise:   " + f.emUso +
              "\n\nVisibilidade: 20 s\nTentativas antes da fila de erros: 3";
          });
        }
      }
    ];

    if (defeito) {
      lista.push({
        passo: "4", titulo: "A análise recusa", conceito: "Tolerância a falhas",
        texto: "O tipo do evento não existe. A Lambda de análise levanta um erro e a mensagem volta para a fila.",
        foco: ["fila", "analise"], fios: [["fila-analise", "vermelho"]],
        prova: function (minha) {
          return esperar(function () { return aws.registros("analise", Date.now() - 180000); },
            function (r) { return r.some(function (l) { return l.message.indexOf(aceitos[0].event_id) >= 0 || /tipo desconhecido/.test(l.message); }); }, 25000, minha)
            .then(function (r) {
              var erros = r.filter(function (l) { return /tipo desconhecido/.test(l.message); }).slice(-1);
              if (!erros.length) return "O erro ainda não apareceu nos registros.";
              return "Registro da função:\n\n" + erros[0].message.split(/Traceback/)[0].trim() +
                "\n\nA mensagem não é apagada. A SQS entrega de novo depois de 20 segundos.";
            });
        }
      });
      lista.push({
        passo: "!", titulo: "Fila de erros", conceito: "Dead Letter Queue", cor: "vermelho",
        texto: "Depois de 3 tentativas, a mensagem vai para a fila de erros. Leva cerca de um minuto. Nada se perde.",
        foco: ["fila", "erros"], fios: [["fila-erros", "vermelho"]],
        prova: function (minha) {
          var inicial = guardadosAntes;
          $("guia-prova").textContent = "Esperando as 3 tentativas...";
          return esperar(function () { return aws.fila("fila-erros"); },
            function (f) { return f.esperando > inicial; }, 100000, minha)
            .then(function (f) { return "fila-erros agora: " + f.esperando + " mensagem(ns)\nAntes do teste:    " + inicial; });
        }
      });
      return lista;
    }

    lista.push({
      passo: "4", titulo: repetido ? "Analisa uma vez só" : "Análise", conceito: repetido ? "Idempotência" : "Contagem por minuto",
      texto: repetido
        ? "Os dois envios têm o mesmo ID. O primeiro é processado. O segundo encontra o ID já gravado e é ignorado."
        : "Outra Lambda soma o contador daquela origem no minuto e compara com os limites.",
      foco: ["analise", "dynamo"], fios: [["fila-analise", "verde"], ["analise-dynamo", "verde"]],
      prova: function (minha) {
        if (repetido) {
          return esperar(function () { return aws.registros("analise", Date.now() - 180000); },
            function (r) { return r.some(function (l) { return l.message.indexOf(aceitos[0].event_id) >= 0 && /repetido/.test(l.message); }); }, 25000, minha)
            .then(function (r) {
              var l = r.filter(function (x) { return x.message.indexOf(aceitos[0].event_id) >= 0; });
              return "Mesmo ID enviado 2 vezes:\n" + aceitos[0].event_id + "\n\nRegistro da função:\n" + (l.length ? l[l.length - 1].message : "aguardando...");
            });
        }
        var minuto = lote[0].horario.slice(0, 16);
        var alvo = normal ? n : n;
        return esperar(function () { return aws.tabela("Contadores"); }, function (t) {
          var soma = 0;
          t.forEach(function (c) {
            if (c.regra === "alto_volume" && c.minuto === minuto && lote.some(function (e) { return e.origem === c.origem; })) soma += c.total;
          });
          return soma >= alvo;
        }, id === "alto-volume" ? 240000 : 40000, minha).then(function (t) {
          var linhas = t.filter(function (c) {
            return c.minuto === minuto && lote.some(function (e) { return e.origem === c.origem; });
          }).map(function (c) { return "  " + c.origem + "  " + c.regra + " = " + c.total; });
          return "Tabela Contadores, deste teste:\n\n" + linhas.join("\n") +
            "\n\nLimites no minuto:\n  senhas erradas: 3 baixo, 5 médio, 10 alto\n  requisições:    100 médio, 200 alto";
        });
      }
    });

    lista.push({
      passo: "5", titulo: normal ? "Nenhum risco" : "Incidente e alerta", cor: normal ? "verde" : "vermelho",
      conceito: normal ? "Sem falso alarme" : "SNS",
      texto: normal
        ? "Nenhuma origem passou dos limites. Nada é gravado como incidente e nenhum alerta sai."
        : "Com risco, o incidente vai para o DynamoDB e o SNS avisa os assinantes: a fila de alertas e a Lambda notificadora.",
      foco: normal ? ["analise", "dynamo"] : ["analise", "dynamo", "sns", "alertas", "notificador"],
      fios: normal ? [["analise-dynamo", "verde"]] : [["analise-dynamo", "ambar"], ["analise-sns", "vermelho"], ["sns-alertas", "vermelho"], ["sns-notificador", "vermelho"], ["notificador-s3", "azul"]],
      prova: function (minha) {
        return esperar(meusIncidentes, function (l) {
          return normal || (l.length && l.some(function (i) { return i.alertado; }) &&
            (cenario.id === "acesso-suspeito" || cenario.id === "repetido" || l.some(function (i) { return i.nivel === "alto"; })));
        }, normal ? 0 : 40000, minha).then(function (l) {
          if (!l.length) return "Incidentes desta rodada: nenhum.";
          return "Incidentes desta rodada: " + l.length + "\n\n" + l.map(function (i) {
            return i.nivel.toUpperCase() + "  " + i.origem + "\n  " + i.motivo + "\n  alerta: " + (i.alertado ? "publicado no SNS" : "não (risco baixo)");
          }).join("\n\n");
        });
      }
    });

    lista.push({
      passo: "6", titulo: "Consulta", conceito: "Consistência eventual",
      texto: "O painel pede a lista de incidentes à API. A Lambda de consulta lê o DynamoDB e a tabela se atualiza.",
      foco: ["painel", "api", "consulta", "dynamo"], fios: [["api-consulta", "verde"], ["consulta-dynamo", "verde"], ["consulta-painel", "verde"]],
      prova: function () {
        return meusIncidentes().then(function (l) {
          return "GET /incidents\n\n" + (l.length ? bonito(l[0]) : "Nenhum incidente deste teste. A lista não mudou.");
        });
      }
    });
    return lista;
  }

  var guardadosAntes = 0;

  function mostrar(i) {
    indice = i;
    var p = passos[i];
    var minha = ++rodada;
    clearInterval(repeticao);

    CS.narrador.quadro("guia", {
      passo: p.passo, titulo: p.titulo, texto: p.texto, conceito: p.conceito,
      cor: p.cor || "verde"
    });
    Array.prototype.forEach.call($("trilha").children, function (t, k) { t.classList.toggle("feito", k <= i); });
    mapa.focar(p.foco);

    function animar() {
      (p.fios || []).reduce(function (antes, f) {
        return antes.then(function () {
          return minha === rodada ? mapa.viajar(f[0], { cor: f[1] }) : null;
        });
      }, Promise.resolve());
    }
    animar();
    // Enquanto o passo estiver aberto, o movimento se repete.
    repeticao = setInterval(animar, Math.max(3200, (p.fios || []).length * 1100 + 1200) * (mapa.lento() ? 3 : 1));

    $("guia-prova").textContent = "Lendo o LocalStack...";
    p.prova(minha).then(function (t) {
      if (minha === rodada) $("guia-prova").textContent = t;
    }).catch(function (e) {
      if (minha === rodada) $("guia-prova").textContent = "Não deu para ler: " + e.message;
    });

    $("guia-voltar").disabled = i === 0;
    $("guia-avancar").innerHTML = (i === passos.length - 1 ? "Rodar de novo" : (i === 0 ? "Enviar e começar" : "Avançar")) + " <kbd>espaço</kbd>";
  }

  var enviando = false;

  function preparar(c) {
    cenario = c;
    aceitos = [];
    lote = c.montar(CS.cenarios.agoraISO());
    passos = montarPassos(c.id);
    $("trilha").innerHTML = passos.map(function () { return "<i></i>"; }).join("");
    mostrar(0);
  }

  function avancar() {
    if (!ativo || enviando) return;
    if (indice === passos.length - 1) return preparar(cenario);
    if (indice === 0) {
      // O envio de verdade acontece aqui. O horário é renovado para cair no
      // minuto em que o teste de fato começa.
      var agora = CS.cenarios.agoraISO();
      lote.forEach(function (e) { e.horario = agora; });
      enviando = true;
      $("guia-avancar").disabled = true;
      $("guia-prova").textContent = "Enviando " + lote.length + " evento(s)...";
      aws.fila("fila-erros").then(function (f) { guardadosAntes = f.esperando; })
        .catch(function () {})
        .then(function () { return CS.cenarios.enviar(cenario, lote); })
        .then(function (a) { aceitos = a; mostrar(1); })
        .catch(function (e) { $("guia-prova").textContent = "Não deu para enviar: " + e.message; })
        .then(function () { enviando = false; $("guia-avancar").disabled = false; });
      return;
    }
    mostrar(indice + 1);
  }

  function voltar() {
    if (ativo && !enviando && indice > 0) mostrar(indice - 1);
  }

  function ligar(v, c) {
    ativo = v;
    $("painel-vivo").hidden = v;
    $("painel-guiado").hidden = !v;
    if (v) {
      preparar(c || cenario || CS.cenarios.porId("forca-bruta"));
    } else {
      rodada++;
      clearInterval(repeticao);
      mapa.focar(null);
    }
  }

  return {
    ligar: ligar, avancar: avancar, voltar: voltar,
    escolher: function (c) { if (!enviando) preparar(c); },
    ativo: function () { return ativo; }
  };
})();
