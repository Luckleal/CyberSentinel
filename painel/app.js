/* Painel do CyberSentinel.
 *
 * Duas coisas: pede os incidentes a GET /incidents de poucos em poucos
 * segundos e dispara os testes do slide 15 em POST /events.
 *
 * O painel nao tem logica de deteccao nenhuma. Ele manda eventos pela API,
 * como um cliente qualquer, e le o resultado. Quem decide o risco e a Lambda
 * de analise.
 */

(function () {
  "use strict";

  var INTERVALO = 4000;        // de quanto em quanto tempo relê
  var MINUTOS_FAIXA = 30;      // células da faixa do tempo

  // ---------------------------------------------------------------- endereco
  function apiPadrao() {
    var host = location.hostname || "localhost";
    return "http://" + host + ":4566/restapis/cyber01/prod/_user_request_";
  }

  var campoApi = document.getElementById("api");
  campoApi.value = localStorage.getItem("cs.api") || apiPadrao();
  campoApi.addEventListener("change", function () {
    localStorage.setItem("cs.api", base());
    buscar();
  });

  function base() {
    return campoApi.value.trim().replace(/\/+$/, "");
  }

  // ------------------------------------------------------------------ eventos
  var IP_ATAQUE = "203.0.113.7";                 // faixa reservada a documentacao
  var IP_DESCONHECIDO = "198.51.100.23";         // idem
  var CONHECIDAS = ["10.0.0.1", "10.0.0.2", "192.168.0.10"];
  var USUARIOS = ["ana", "bruno", "carla", "diego", "admin"];

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
    });
  }

  function escolher(lista) {
    return lista[Math.floor(Math.random() * lista.length)];
  }

  function agoraISO() {
    return new Date().toISOString().replace(/\.\d+Z$/, "Z");
  }

  function evento(tipo, origem, horario, extra) {
    var e = {
      event_id: uuid(),
      tipo: tipo,
      origem: origem,
      usuario: escolher(USUARIOS),
      // O horario vai preso ao instante em que o lote comeca: assim todos os
      // eventos do teste caem na MESMA janela de um minuto, mesmo que a
      // analise termine depois da virada do minuto.
      horario: horario
    };
    if (extra) {
      Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
    }
    return e;
  }

  var PERFIS = {
    "normal": function (h) {
      // 20 eventos comuns: nenhuma origem chega a 3 senhas erradas e o total
      // fica muito abaixo de 100 requisicoes. Esperado: nada.
      var lote = [];
      for (var i = 0; i < 20; i++) {
        var tipo = i % 10 === 0 ? "login_falho"
                 : (i % 3 === 0 ? "login_ok" : "requisicao");
        lote.push(evento(tipo, CONHECIDAS[i % CONHECIDAS.length], h,
                         { rota: "/relatorios" }));
      }
      return { lote: lote, espera: "nenhum incidente novo" };
    },

    "forca-bruta": function (h) {
      var lote = [];
      for (var i = 0; i < 10; i++) {
        lote.push(evento("login_falho", IP_ATAQUE, h, { usuario: "admin" }));
      }
      return { lote: lote, espera: "incidente alto em " + IP_ATAQUE + ", um alerta" };
    },

    "alto-volume": function (h) {
      var lote = [];
      for (var i = 0; i < 200; i++) {
        lote.push(evento("requisicao", IP_ATAQUE, h, { rota: "/api/dados" }));
      }
      return { lote: lote, espera: "incidente alto por 200 requisicoes" };
    },

    "conta-comprometida": function (h) {
      var lote = [];
      for (var i = 0; i < 6; i++) {
        lote.push(evento("login_falho", IP_ATAQUE, h, { usuario: "admin" }));
      }
      lote.push(evento("login_ok", IP_ATAQUE, h, { usuario: "admin" }));
      return { lote: lote, espera: "alto: login aceito depois das falhas", serie: true };
    },

    "acesso-suspeito": function (h) {
      return {
        lote: [evento("acesso_admin", IP_DESCONHECIDO, h, { rota: "/admin" })],
        espera: "medio: rota de admin de origem desconhecida"
      };
    },

    "defeito": function (h) {
      // Tipo que o sistema nao conhece. A ingestao aceita (ela e permissiva),
      // a analise recusa, o SQS tenta 3 vezes e a mensagem cai na fila de
      // erros. Nada se perde, e nada vira incidente.
      return {
        lote: [{
          event_id: uuid(),
          tipo: "evento_que_nao_existe",
          origem: IP_ATAQUE,
          horario: h
        }],
        espera: "nenhum incidente: vai para a fila de erros"
      };
    },

    "repetido": function (h) {
      // O MESMO event_id duas vezes. A segunda e ignorada pela idempotencia.
      var e = evento("acesso_admin", IP_DESCONHECIDO, h, { rota: "/admin" });
      return {
        lote: [e, JSON.parse(JSON.stringify(e))],
        espera: "um unico registro e um unico alerta"
      };
    }
  };

  // ------------------------------------------------------------------- envio
  var saida = document.getElementById("aviso");

  function dizer(texto, classe) {
    saida.textContent = texto;
    saida.className = "saida" + (classe ? " " + classe : "");
  }

  function postar(corpo) {
    return fetch(base() + "/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(corpo)
    }).then(function (r) {
      if (!r.ok) throw new Error("a API respondeu " + r.status);
      return r.json();
    });
  }

  function enviar(lote, serie) {
    // Em pedacos de 50, para nenhum pedido ficar grande demais. Alguns perfis
    // precisam de ordem (o login aceito tem de chegar depois das falhas), e
    // por isso os pedidos vao sempre um depois do outro.
    var pedacos = [];
    var tamanho = serie ? 1 : 50;
    for (var i = 0; i < lote.length; i += tamanho) {
      pedacos.push(lote.slice(i, i + tamanho));
    }
    return pedacos.reduce(function (antes, pedaco) {
      return antes.then(function (n) {
        return postar(pedaco.length === 1 ? pedaco[0] : pedaco).then(function () {
          return n + pedaco.length;
        });
      });
    }, Promise.resolve(0));
  }

  var botoes = Array.prototype.slice.call(document.querySelectorAll("[data-perfil]"));

  function disparar(botao) {
    if (botao.disabled) return;
    var preparado = PERFIS[botao.getAttribute("data-perfil")](agoraISO());

    botoes.forEach(function (b) { b.disabled = true; });
    botao.classList.add("rodando");
    dizer("enviando " + preparado.lote.length + " evento(s)...");

    enviar(preparado.lote, preparado.serie).then(function (n) {
      dizer(
        n + " evento(s) aceito(s) pela API.\n" +
        "esperado: " + preparado.espera + ".\n" +
        "a analise e assincrona: a tabela se atualiza sozinha.",
        "feito"
      );
      reler();
    }).catch(function (erro) {
      dizer("nao deu para enviar: " + erro.message, "erro");
    }).then(function () {
      botoes.forEach(function (b) { b.disabled = false; });
      botao.classList.remove("rodando");
    });
  }

  botoes.forEach(function (botao) {
    botao.addEventListener("click", function () { disparar(botao); });
  });

  // Atalhos de teclado: 1 a 7 disparam os testes na ordem em que aparecem.
  document.addEventListener("keydown", function (ev) {
    if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
    var alvo = ev.target;
    if (alvo && /^(INPUT|SELECT|TEXTAREA)$/.test(alvo.tagName)) return;
    var botao = botoes.filter(function (b) {
      return b.getAttribute("data-tecla") === ev.key;
    })[0];
    if (botao) {
      ev.preventDefault();
      disparar(botao);
    }
  });

  // -------------------------------------------------------------------- login
  // A aplicacao vigiada. Nada aqui conhece as regras de deteccao: a tela manda
  // usuario e senha para POST /login, e quem avisa o CyberSentinel e a Lambda
  // de login, do outro lado. E essa a diferenca entre esta caixa e os botoes
  // acima: ali o navegador inventa o ataque, aqui alguem erra uma senha de
  // verdade e o evento nasce da tentativa que de fato falhou.
  var formLogin = document.getElementById("form-login");
  var campoUsuario = document.getElementById("login-usuario");
  var campoSenha = document.getElementById("login-senha");
  var botaoEntrar = document.getElementById("botao-entrar");
  var botaoCadastrar = document.getElementById("botao-cadastrar");
  var avisoLogin = document.getElementById("login-aviso");

  // Quantas senhas erradas seguidas, so para a mensagem na tela saber o que
  // dizer. A contagem que vale e a da Lambda de analise, no DynamoDB.
  var erradas = 0;

  function dizerLogin(texto, classe) {
    avisoLogin.textContent = texto;
    avisoLogin.className = "saida" + (classe ? " " + classe : "");
  }

  function pedir(rota, dados) {
    return fetch(base() + rota, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(dados)
    }).then(function (r) {
      return r.json().then(function (corpo) {
        return { codigo: r.status, corpo: corpo || {} };
      });
    });
  }

  function tentar(rota) {
    var usuario = campoUsuario.value.trim().toLowerCase();
    var senha = campoSenha.value;
    if (!usuario || !senha) {
      dizerLogin("informe usuario e senha.", "erro");
      return;
    }

    botaoEntrar.disabled = true;
    botaoCadastrar.disabled = true;
    dizerLogin(rota === "/register" ? "cadastrando..." : "conferindo a senha...");

    pedir(rota, { usuario: usuario, senha: senha }).then(function (r) {
      if (rota === "/register") {
        if (r.codigo === 201) {
          erradas = 0;
          dizerLogin(
            "usuario " + usuario + " cadastrado.\n" +
            "a senha foi guardada como PBKDF2, nao como texto.\n" +
            "agora erre a senha tres vezes e olhe a tabela.",
            "feito"
          );
        } else {
          dizerLogin(r.corpo.erro || ("a API respondeu " + r.codigo), "erro");
        }
      } else if (r.codigo === 200) {
        if (erradas >= 5) {
          dizerLogin(
            "entrou — depois de " + erradas + " senhas erradas.\n" +
            "isso e exatamente conta comprometida: um login aceito no fim\n" +
            "de uma sequencia de erros. olhe a tabela: incidente alto.",
            "feito"
          );
        } else {
          dizerLogin(
            "entrou. saiu um evento login_ok daqui.\n" +
            "sem senhas erradas antes, nada acende — e esta certo assim.",
            "feito"
          );
        }
        erradas = 0;
      } else if (r.codigo === 401) {
        erradas += 1;
        dizerLogin(
          "senha incorreta (" + erradas + ").\n" +
          "saiu um login_falho de " + (r.corpo.origem || "?") + ".\n" +
          (erradas < 3
            ? "com tres o incidente aparece ao lado."
            : "olhe a tabela."),
          "erro"
        );
      } else {
        dizerLogin(r.corpo.erro || ("a API respondeu " + r.codigo), "erro");
      }

      // A senha some e o foco volta para ela: sao seis tentativas para
      // demonstrar a conta comprometida, e elas precisam caber num minuto.
      campoSenha.value = "";
      campoSenha.focus();
      reler();
    }).catch(function (erro) {
      dizerLogin("nao deu para falar com a API: " + erro.message, "erro");
    }).then(function () {
      botaoEntrar.disabled = false;
      botaoCadastrar.disabled = false;
    });
  }

  formLogin.addEventListener("submit", function (ev) {
    ev.preventDefault();
    tentar("/login");
  });
  botaoCadastrar.addEventListener("click", function () { tentar("/register"); });

  // Trocar de usuario zera a contagem da mensagem.
  campoUsuario.addEventListener("input", function () { erradas = 0; });

  // ------------------------------------------------------------------ leitura
  // Consistencia eventual: o incidente aparece um pouco depois do envio.
  // Algumas releituras em sequencia, sem travar a tela.
  function reler() {
    [1200, 3000, 6000, 10000, 16000, 24000].forEach(function (ms) {
      setTimeout(buscar, ms);
    });
  }

  var corpo = document.getElementById("corpo");
  var luz = document.getElementById("luz");
  var estado = document.getElementById("estado-texto");
  var filtroNivel = document.getElementById("filtro-nivel");
  var faixa = document.getElementById("faixa");
  var faixaDe = document.getElementById("faixa-de");
  var vistos = Object.create(null);
  var primeira = true;
  var abertos = Object.create(null);

  filtroNivel.addEventListener("change", buscar);

  var NOME_REGRA = {
    forca_bruta: "forca bruta",
    alto_volume: "alto volume",
    conta_comprometida: "conta comprometida",
    acesso_suspeito: "acesso suspeito"
  };

  var ROTULO = { alto: "alto", medio: "médio", baixo: "baixo" };

  // Tudo que vem da API passa por aqui antes de virar HTML.
  function esc(valor) {
    var div = document.createElement("div");
    div.textContent = (valor === undefined || valor === null) ? "" : String(valor);
    return div.innerHTML;
  }

  function hora(iso) {
    return String(iso || "").replace("T", " ").replace(/(\+00:00|Z)$/, "");
  }

  // "2026-11-29T17:46" -> "29/11 17:46". Na tabela o ano não acrescenta nada:
  // a janela inteira do painel são os últimos minutos.
  function minutoCurto(m) {
    var p = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})$/.exec(String(m || ""));
    return p ? p[3] + "/" + p[2] + " " + p[4] : String(m || "");
  }

  // --------------------------------------------------------- faixa do tempo
  function minutoISO(data) {
    return data.toISOString().slice(0, 16);
  }

  function desenharFaixa(itens) {
    var ORDEM = { baixo: 1, medio: 2, alto: 3 };
    var pior = Object.create(null);
    itens.forEach(function (i) {
      var m = String(i.minuto || "");
      if (!m) return;
      if (!pior[m] || ORDEM[i.nivel] > ORDEM[pior[m]]) pior[m] = i.nivel;
    });

    var agora = new Date();
    agora.setUTCSeconds(0, 0);
    var html = "";
    var primeiroMinuto = "";
    for (var k = MINUTOS_FAIXA - 1; k >= 0; k--) {
      var d = new Date(agora.getTime() - k * 60000);
      var m = minutoISO(d);
      if (k === MINUTOS_FAIXA - 1) primeiroMinuto = m;
      var nivel = pior[m];
      html += "<span" + (nivel ? " data-nivel=\"" + esc(nivel) + "\"" : "") +
              " title=\"" + esc(m.replace("T", " ")) +
              (nivel ? " · " + esc(nivel) : " · sem incidentes") + "\"></span>";
    }
    faixa.innerHTML = html;
    faixaDe.textContent = "← " + MINUTOS_FAIXA + " min (" +
                          primeiroMinuto.slice(11) + ")";
  }

  // ----------------------------------------------------------------- tabela
  function linhaDetalhe(i) {
    return (
      "<tr class=\"detalhe\" data-de=\"" + esc(i.incidente_id) + "\"><td colspan=\"7\"><dl>" +
      "<dt>incidente</dt><dd>" + esc(i.incidente_id) + "</dd>" +
      "<dt>aberto em</dt><dd>" + esc(hora(i.criado_em)) + "</dd>" +
      "<dt>atualizado</dt><dd>" + esc(hora(i.atualizado_em)) + "</dd>" +
      "<dt>usuario</dt><dd>" + esc(i.usuario || "—") + "</dd>" +
      "<dt>eventos</dt><dd>" + esc(i.eventos) + " avaliacao(oes) elevaram este incidente</dd>" +
      "<dt>alerta</dt><dd>" + (i.alertado
        ? "publicado no SNS em " + esc(hora(i.alertado_em))
        : "nao publicado (risco baixo so fica registrado)") + "</dd>" +
      "</dl></td></tr>"
    );
  }

  function desenhar(dados) {
    var itens = dados.incidentes || [];
    var resumo = dados.resumo || {};

    document.getElementById("n-alto").textContent = resumo.alto || 0;
    document.getElementById("n-medio").textContent = resumo.medio || 0;
    document.getElementById("n-baixo").textContent = resumo.baixo || 0;
    document.getElementById("n-alertas").textContent = dados.alertados || 0;

    desenharFaixa(itens);

    if (!itens.length) {
      corpo.innerHTML = "<tr class=\"vazio\"><td colspan=\"7\">sem incidentes" +
        (filtroNivel.value ? " de nivel " + esc(filtroNivel.value) : "") +
        "</td></tr>";
      primeira = false;
      return;
    }

    corpo.innerHTML = itens.map(function (i) {
      var marca = i.incidente_id + "#" + i.nivel;
      var nova = !primeira && !vistos[marca];
      vistos[marca] = true;
      var aberto = !!abertos[i.incidente_id];

      var linha =
        "<tr class=\"linha" + (nova ? " nova" : "") + (aberto ? " aberta" : "") +
        "\" data-id=\"" + esc(i.incidente_id) + "\">" +
        "<td><span class=\"nivel\" data-nivel=\"" + esc(i.nivel) + "\">" +
            esc(ROTULO[i.nivel] || i.nivel) + "</span></td>" +
        "<td class=\"ip\">" + esc(i.origem) + "</td>" +
        "<td class=\"regra-nome\">" + esc(NOME_REGRA[i.regra] || i.regra) + "</td>" +
        "<td class=\"motivo\">" + esc(i.motivo) + "</td>" +
        "<td class=\"num\">" + esc(i.total) + "</td>" +
        "<td class=\"quando\">" + esc(minutoCurto(i.minuto)) + "</td>" +
        "<td>" + (i.alertado
          ? "<span class=\"enviado\">enviado</span>"
          : "<span class=\"pendente\">—</span>") + "</td>" +
        "</tr>";

      return aberto ? linha + linhaDetalhe(i) : linha;
    }).join("");
    primeira = false;
  }

  // Clicar numa linha abre o detalhe daquele incidente.
  corpo.addEventListener("click", function (ev) {
    var tr = ev.target.closest ? ev.target.closest("tr.linha") : null;
    if (!tr) return;
    var id = tr.getAttribute("data-id");
    if (abertos[id]) delete abertos[id]; else abertos[id] = true;
    buscar();
  });

  // ---------------------------------------------------------------- leitura
  function buscar() {
    var url = base() + "/incidents?limite=60";
    if (filtroNivel.value) {
      url += "&nivel=" + encodeURIComponent(filtroNivel.value);
    }

    return fetch(url, { headers: { accept: "application/json" } })
      .then(function (r) {
        if (!r.ok) throw new Error("a API respondeu " + r.status);
        return r.json();
      })
      .then(function (dados) {
        luz.className = "luz on";
        estado.textContent = new Date().toLocaleTimeString("pt-BR");
        desenhar(dados);
      })
      .catch(function (erro) {
        luz.className = "luz off";
        estado.textContent = "sem resposta";
        if (primeira) {
          corpo.innerHTML = "<tr class=\"vazio\"><td colspan=\"7\">" +
            esc(base()) + "<br>" + esc(erro.message) + "</td></tr>";
        }
      });
  }

  buscar();
  setInterval(buscar, INTERVALO);
})();
