/* A tela de login: a aplicação que o CyberSentinel vigia.
 *
 * Nada aqui conhece as regras de detecção. A tela manda usuário e senha para
 * POST /register e POST /login, e quem avisa o CyberSentinel é a Lambda de
 * login, do outro lado. No modo automático os campos são preenchidos sozinhos,
 * com um usuário de teste novo a cada rodada; no manual, quem digita é a
 * pessoa. */
window.CS = window.CS || {};

CS.login = (function () {
  "use strict";

  var avisos = { enviou: function () {}, respondeu: function () {} };
  var erradas = 0;
  var origem = "";  // usada pelo automático para achar os incidentes
  var ocupado = false;

  function $(id) { return document.getElementById(id); }
  function sorteio(n) {
    return Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(n)), function (b) {
      return "abcdefghjkmnpqrstuvwxyz23456789"[b % 31];
    }).join("");
  }

  function dizer(codigo, texto, cor) {
    var r = $("login-resposta");
    r.dataset.cor = cor || "";
    r.querySelector("b").textContent = codigo;
    r.querySelector("span").textContent = texto;
    r.classList.remove("troca"); void r.offsetWidth; r.classList.add("troca");
  }

  function marcar(certa) {
    var t = document.createElement("i");
    t.className = certa ? "certa" : "errada";
    t.textContent = certa ? "✓" : "✕";
    $("login-tentativas").appendChild(t);
    while ($("login-tentativas").children.length > 12) $("login-tentativas").firstChild.remove();
  }

  function evento(tipo) {
    $("login-evento").textContent = "O detector recebeu " + tipo + ", sem a senha.";
  }

  function limpar() {
    erradas = 0;
    $("login-usuario").value = "";
    $("login-senha").value = "";
    $("login-tentativas").textContent = "";
    $("login-evento").textContent = "";
    dizer("...", "Cadastre um usuário e depois erre a senha.");
  }

  /* Um pedido de verdade para a aplicação. */
  function tentar(rota) {
    var usuario = $("login-usuario").value.trim().toLowerCase();
    var senha = $("login-senha").value;
    if (!usuario || !senha) {
      dizer("!", "Informe usuário e senha.", "vermelho");
      return Promise.resolve(null);
    }
    if (ocupado) return Promise.resolve(null);
    ocupado = true;
    var botao = $(rota === "/register" ? "login-cadastrar" : "login-entrar");
    botao.classList.add("apertado");
    dizer("...", rota === "/register" ? "Cadastrando." : "Conferindo a senha.");
    avisos.enviou(rota, usuario);

    return fetch(CS.cenarios.api() + rota, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ usuario: usuario, senha: senha })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (c) {
        return { codigo: r.status, corpo: c || {} };
      });
    }).then(function (r) {
      if (r.corpo.origem) origem = r.corpo.origem;
      var cego = r.corpo.vigiado === false ? " O detector não respondeu." : "";
      if (rota === "/register" && r.codigo === 201) {
        erradas = 0;
        dizer("201", "Cadastrado. A senha foi guardada só como PBKDF2.", "verde");
        evento("requisicao");
      } else if (rota === "/login" && r.codigo === 200) {
        marcar(true);
        dizer("200", (erradas >= 5
          ? "Entrou depois de " + erradas + " senhas erradas: sinal de conta invadida."
          : "Entrou. Sem muitos erros antes, nada acende.") + cego, erradas >= 5 ? "ambar" : "verde");
        evento("login_ok");
        erradas = 0;
      } else if (rota === "/login" && r.codigo === 401) {
        erradas += 1;
        marcar(false);
        dizer("401", "Senha incorreta (" + erradas + " seguida" + (erradas > 1 ? "s" : "") + ")." + cego, "vermelho");
        evento("login_falho");
      } else {
        dizer(String(r.codigo), r.corpo.erro || "A aplicação de login não respondeu como esperado. O ambiente foi recriado?", "vermelho");
      }
      $("login-senha").value = "";
      avisos.respondeu();
      return r;
    }).catch(function (e) {
      dizer("!", "Não deu para falar com a API: " + e.message, "vermelho");
      return null;
    }).then(function (r) {
      ocupado = false;
      botao.classList.remove("apertado");
      return r;
    });
  }

  /* A demonstração automática: cadastra, erra seis vezes e acerta.
     `ctrl` vem do modo automático: esperar (respeitando a pausa) e informar o
     andamento. Devolve onde e quando procurar os incidentes. */
  function roteiro(ctrl) {
    var usuario = "visitante-" + sorteio(4);
    var senha = sorteio(10);
    var lote = [];

    function digitar(id, texto, ritmo) {
      $(id).value = "";
      return texto.split("").reduce(function (antes, letra) {
        return antes.then(function () { return ctrl.dormir(ritmo); })
          .then(function () { $(id).value += letra; });
      }, Promise.resolve());
    }

    function pedir(rota) {
      return ctrl.dormir(250).then(function () {
        var quando = CS.cenarios.agoraISO();
        return tentar(rota).then(function (r) {
          ctrl.vivo();
          if (!r || r.codigo >= 500 || r.codigo === 404 || r.codigo === 403) {
            throw new Error("a aplicação de login não respondeu");
          }
          if (origem && rota === "/login") {
            lote.push({ origem: origem, horario: quando });
            lote.push({ origem: origem, horario: CS.cenarios.agoraISO() });
          }
        });
      });
    }

    /* As regras contam por minuto: começa só se as sete tentativas couberem. */
    function minutoCheio() {
      var s = new Date().getUTCSeconds();
      if (s <= 28) return Promise.resolve();
      ctrl.passo("esperando o minuto virar: " + (60 - s) + " s", .15);
      return ctrl.dormir(1000).then(minutoCheio);
    }

    limpar();
    return ctrl.dormir(300)
      .then(function () { ctrl.passo("cadastrando o usuário", .08); return digitar("login-usuario", usuario, 55); })
      .then(function () { return digitar("login-senha", senha, 55); })
      .then(function () { return pedir("/register"); })
      .then(function () { return ctrl.dormir(2200); })
      .then(minutoCheio)
      .then(function () {
        var fila = Promise.resolve();
        [1, 2, 3, 4, 5, 6].forEach(function (n) {
          fila = fila.then(function () {
            ctrl.passo("senha errada " + n + " de 6", .15 + .08 * n);
            return digitar("login-senha", sorteio(8), 30);
          }).then(function () { return pedir("/login"); })
            .then(function () { return ctrl.dormir(900); });
        });
        return fila;
      })
      .then(function () { ctrl.passo("agora a senha certa", .7); return ctrl.dormir(1200); })
      .then(function () { return digitar("login-senha", senha, 80); })
      .then(function () { return pedir("/login"); })
      .then(function () { return lote; });
  }

  function mostrar(v) {
    $("login").hidden = !v;
    $("painel-vivo").classList.toggle("com-login", v);
  }

  $("login-form").addEventListener("submit", function (ev) { ev.preventDefault(); tentar("/login"); });
  $("login-cadastrar").addEventListener("click", function () { tentar("/register"); });
  // Trocar de usuário zera a contagem da mensagem.
  $("login-usuario").addEventListener("input", function () { erradas = 0; $("login-tentativas").textContent = ""; });

  limpar();

  return {
    configurar: function (a) { avisos = a; },
    mostrar: mostrar, limpar: limpar, roteiro: roteiro
  };
})();
