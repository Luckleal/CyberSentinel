/* Os testes do plano (slide 15) e o envio pela API, como um cliente qualquer. */
window.CS = window.CS || {};

CS.cenarios = (function () {
  "use strict";

  var PADRAO = "http://" + (location.hostname || "localhost") +
    ":4566/restapis/cyber01/prod/_user_request_";

  // O endereço pode ser trocado no rodapé; a escolha fica neste navegador.
  var API = PADRAO;
  try { API = localStorage.getItem("cs.api") || PADRAO; } catch (e) { /* sem armazenamento */ }

  function definirApi(v) {
    API = String(v || "").trim().replace(/\/+$/, "") || PADRAO;
    try {
      if (API === PADRAO) localStorage.removeItem("cs.api");
      else localStorage.setItem("cs.api", API);
    } catch (e) { /* sem armazenamento */ }
    return API;
  }

  var CONHECIDAS = ["10.0.0.1", "10.0.0.2", "192.168.0.10"];
  var USUARIOS = ["ana", "bruno", "carla", "diego", "admin"];

  // Cada rodada usa um IP novo das faixas reservadas à documentação, para um
  // teste não somar contador no outro quando são feitos no mesmo minuto.
  function ipNovo(faixa) {
    return faixa + (2 + Math.floor(Math.random() * 250));
  }

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      return (c === "x" ? r : (r & 3) | 8).toString(16);
    });
  }

  // O horário vai preso ao início do lote: todos os eventos de um teste caem na
  // mesma janela de um minuto, mesmo que a análise termine depois.
  function evento(tipo, origem, horario, extra) {
    var e = {
      event_id: uuid(), tipo: tipo, origem: origem,
      usuario: USUARIOS[Math.floor(Math.random() * USUARIOS.length)], horario: horario
    };
    Object.keys(extra || {}).forEach(function (k) { e[k] = extra[k]; });
    return e;
  }

  function repetir(n, fn) {
    var l = [];
    for (var i = 0; i < n; i++) l.push(fn(i));
    return l;
  }

  var LISTA = [
    {
      // Não monta eventos: quem os cria é a Lambda de login (veja login.js).
      id: "login", login: true, conceito: "Aplicação vigiada",
      conta: "Uma tela de login de verdade: cadastro, seis senhas erradas e depois a certa. Nenhum evento é inventado pelo painel.",
      nome: "Login real", espera: "força bruta e invasão"
    },
    {
      id: "normal", ritmo: 500, conceito: "Sem falso alarme",
      conta: "Vinte acessos comuns, de origens que o sistema conhece. Um bom detector fica quieto.",
      nome: "Tráfego normal", espera: "nenhum incidente",
      montar: function (h) {
        return repetir(20, function (i) {
          var tipo = i % 10 === 0 ? "login_falho" : (i % 3 === 0 ? "login_ok" : "requisicao");
          return evento(tipo, CONHECIDAS[i % 3], h, { rota: "/relatorios" });
        });
      }
    },
    {
      id: "forca-bruta", ritmo: 1300, conceito: "Contagem por minuto",
      conta: "Alguém tenta adivinhar uma senha: dez erros seguidos da mesma origem. Acompanhe o contador subir.",
      nome: "Força bruta", espera: "alto e 1 alerta",
      montar: function (h) {
        var ip = ipNovo("203.0.113.");
        return repetir(10, function () { return evento("login_falho", ip, h, { usuario: "admin" }); });
      }
    },
    {
      id: "conta-comprometida", ritmo: 1400, conceito: "Orientação a eventos",
      conta: "Seis senhas erradas e, em seguida, um login aceito. A sequência é o sinal de perigo.",
      nome: "Conta invadida", espera: "alto", serie: true,
      montar: function (h) {
        var ip = ipNovo("203.0.113.");
        var l = repetir(6, function () { return evento("login_falho", ip, h, { usuario: "admin" }); });
        l.push(evento("login_ok", ip, h, { usuario: "admin" }));
        return l;
      }
    },
    {
      id: "acesso-suspeito", ritmo: 0, conceito: "Publicar e assinar",
      conta: "Uma rota de administração acessada de uma origem desconhecida. Um único evento basta.",
      nome: "Acesso suspeito", espera: "médio",
      montar: function (h) {
        return [evento("acesso_admin", ipNovo("198.51.100."), h, { rota: "/admin" })];
      }
    },
    {
      id: "repetido", ritmo: 3500, conceito: "Idempotência",
      conta: "O mesmo evento enviado duas vezes, como num reenvio da rede. Só pode contar uma.",
      nome: "Repetição", espera: "conta uma vez só",
      montar: function (h) {
        var e = evento("acesso_admin", ipNovo("198.51.100."), h, { rota: "/admin" });
        return [e, JSON.parse(JSON.stringify(e))];
      }
    },
    {
      id: "defeito", ritmo: 0, conceito: "Tolerância a falhas",
      conta: "Um evento com defeito, de propósito. A análise falha três vezes e ele vai para a fila de erros.",
      nome: "Falha na análise", espera: "fila de erros",
      montar: function (h) {
        return [evento("evento_que_nao_existe", ipNovo("203.0.113."), h)];
      }
    },
    {
      id: "alto-volume", ritmo: 0, conceito: "Desacoplamento e elasticidade",
      conta: "Duzentas requisições de uma vez. A ingestão aceita tudo e a fila segura o excesso.",
      nome: "Alto volume", espera: "200 pedidos, alto",
      montar: function (h) {
        var ip = ipNovo("203.0.113.");
        return repetir(200, function () { return evento("requisicao", ip, h, { rota: "/api/dados" }); });
      }
    }
  ];

  function agoraISO() {
    return new Date().toISOString().replace(/\.\d+Z$/, "Z");
  }

  function postar(corpo) {
    return fetch(API + "/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(corpo)
    }).then(function (r) {
      if (!r.ok) throw new Error("a API respondeu " + r.status);
      return r.json();
    });
  }

  /* Envia em pedaços de 10, em ordem. Quando a ordem importa (o login aceito
     tem de chegar depois das falhas), um por vez. */
  function enviar(cenario, lote, seguir) {
    var tamanho = cenario.serie ? 1 : 10;
    var fila = Promise.resolve([]);
    for (var i = 0; i < lote.length; i += tamanho) {
      (function (pedaco) {
        fila = fila.then(function (aceitos) {
          // Quem chamou pode abandonar o envio no meio (troca de teste).
          if (seguir && !seguir()) return aceitos;
          return postar(pedaco.length === 1 ? pedaco[0] : pedaco).then(function (d) {
            return aceitos.concat(d.eventos || []);
          });
        });
      })(lote.slice(i, i + tamanho));
    }
    return fila;
  }

  function incidentes() {
    return fetch(API + "/incidents?limite=200").then(function (r) {
      if (!r.ok) throw new Error("a API respondeu " + r.status);
      return r.json();
    });
  }

  return {
    lista: LISTA,
    porId: function (id) { return LISTA.filter(function (c) { return c.id === id; })[0]; },
    agoraISO: agoraISO, enviar: enviar, postar: postar, incidentes: incidentes,
    api: function () { return API; }, definirApi: definirApi
  };
})();
