# -*- coding: utf-8 -*-
"""Lambda de login — a aplicação que o CyberSentinel vigia.

    POST /register   cadastra um usuário
    POST /login      confere a senha

Esta função **não detecta nada**. Ela faz o que qualquer sistema de login
faz — guarda a senha protegida, confere, responde — e, a cada tentativa,
manda um evento para o CyberSentinel pela mesma API que qualquer cliente
usaria (`POST /events`). É essa a graça: o detector não sabe que o login
existe, e o login não sabe como a detecção funciona. Os dois se falam por
um evento, e só.

É também o que torna a demonstração honesta. O gerador de tráfego inventa
ataques; aqui ninguém inventa nada — alguém erra uma senha de verdade, numa
tela de verdade, e o incidente nasce disso.

Três decisões que valem explicar:

* **A senha nunca sai daqui.** O evento leva tipo, origem e usuário — nunca
  a senha, nem a certa nem a errada. Um registro central de segurança que
  carregasse senhas seria, ele próprio, o vazamento que deveria evitar.

* **A senha não é guardada.** O que fica no DynamoDB é o resultado do
  PBKDF2-HMAC-SHA256 com um sal aleatório por usuário. De lá não se volta
  para a senha: quem roubar a tabela não ganha as senhas de ninguém.

* **Usuário que não existe recebe a mesma resposta** de quem errou a senha.
  Se a resposta fosse diferente, qualquer um descobriria qual nome existe
  antes de começar a chutar senhas.

A telemetria é "melhor esforço": se o CyberSentinel estiver fora do ar, o
login continua funcionando e apenas registra que não conseguiu avisar. Um
sistema de segurança que derruba o login quando ele mesmo cai causa mais
dano do que previne.
"""

import base64
import hashlib
import hmac
import json
import os
import secrets
import sys
import urllib.error
import urllib.request
import uuid

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import comum  # noqa: E402

TABELA_USUARIOS = os.environ["TABELA_USUARIOS"]
API_ID = os.environ.get("API_ID", "cyber01")
API_STAGE = os.environ.get("API_STAGE", "prod")

usuarios = comum.recurso("dynamodb").Table(TABELA_USUARIOS)

# PBKDF2 com 120 mil repetições: rápido o bastante para uma tela de login
# (uns 100 ms) e lento o bastante para tornar a força bruta sobre a tabela
# roubada cara. O número fica guardado junto do hash, então dá para subir
# depois sem invalidar as senhas antigas.
ITERACOES = 120_000
ALGORITMO = "pbkdf2_sha256"

MIN_USUARIO = 3
MIN_SENHA = 4


# ------------------------------------------------------------------- senhas
def proteger(senha, sal=None, iteracoes=ITERACOES):
    """Transforma a senha no que vai para o banco. Sem volta."""
    sal = sal or secrets.token_bytes(16)
    bruto = hashlib.pbkdf2_hmac("sha256", senha.encode("utf-8"), sal, iteracoes)
    return "%s$%d$%s$%s" % (
        ALGORITMO,
        iteracoes,
        base64.b64encode(sal).decode("ascii"),
        base64.b64encode(bruto).decode("ascii"),
    )


def confere(senha, guardado):
    """Confere a senha contra o que está guardado, em tempo constante."""
    try:
        algoritmo, iteracoes, sal, _ = str(guardado).split("$")
        if algoritmo != ALGORITMO:
            return False
        candidato = proteger(senha, base64.b64decode(sal), int(iteracoes))
    except (ValueError, TypeError):
        return False
    # compare_digest não devolve mais cedo quando os primeiros caracteres
    # batem: sem isso, o tempo da resposta contaria quanto a senha acertou.
    return hmac.compare_digest(candidato, str(guardado))


# -------------------------------------------------------------- telemetria
def url_eventos():
    return "%s/restapis/%s/%s/_user_request_/events" % (
        comum.endereco(), API_ID, API_STAGE
    )


def avisar(tipo, origem, usuario, **extra):
    """Manda um evento ao CyberSentinel pela API pública, como um cliente.

    Poderia escrever direto na fila — seria mais rápido e mais frágil. Indo
    pela API, esta função é só mais um produtor de eventos: no dia em que o
    endereço do CyberSentinel mudar, muda uma variável de ambiente e nada
    mais. E o evento passa pelos mesmos passos de qualquer outro, inclusive
    a cópia bruta no S3.
    """
    evento = {
        "event_id": str(uuid.uuid4()),
        "tipo": tipo,
        "origem": origem,
        "usuario": usuario,
        "horario": comum.agora_iso(),
        "aplicacao": "login",
    }
    evento.update(extra)

    pedido = urllib.request.Request(
        url_eventos(),
        data=json.dumps(evento, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(pedido, timeout=5) as resposta:
            print("login: evento %s de %s avisado (HTTP %d)"
                  % (tipo, origem, resposta.status))
            return True
    except (urllib.error.URLError, OSError) as erro:
        # O login continua funcionando sem o detector. Só fica cego.
        print("login: nao consegui avisar o CyberSentinel: %s" % erro)
        return False


# ------------------------------------------------------------------- pedido
def corpo_do_pedido(event):
    bruto = (event or {}).get("body")
    if bruto is None:
        return {}
    if event.get("isBase64Encoded"):
        bruto = base64.b64decode(bruto).decode("utf-8")
    corpo = json.loads(bruto)
    if not isinstance(corpo, dict):
        raise ValueError("o corpo precisa ser um objeto JSON")
    return corpo


def ip_de_origem(event):
    try:
        return event["requestContext"]["identity"]["sourceIp"]
    except (KeyError, TypeError):
        return "0.0.0.0"


def rota(event):
    caminho = (event or {}).get("resource") or (event or {}).get("path") or ""
    return caminho.rstrip("/").rsplit("/", 1)[-1].lower()


# ------------------------------------------------------------------ cadastro
def cadastrar(usuario, senha, origem):
    if len(usuario) < MIN_USUARIO:
        return comum.resposta(
            400, {"erro": "o usuário precisa de pelo menos %d letras" % MIN_USUARIO}
        )
    if len(senha) < MIN_SENHA:
        return comum.resposta(
            400, {"erro": "a senha precisa de pelo menos %d caracteres" % MIN_SENHA}
        )

    try:
        usuarios.put_item(
            Item={
                "usuario": usuario,
                "senha": proteger(senha),
                "criado_em": comum.agora_iso(),
            },
            ConditionExpression="attribute_not_exists(usuario)",
        )
    except Exception as erro:
        if "ConditionalCheckFailed" in str(erro):
            return comum.resposta(409, {"erro": "esse usuário já existe"})
        raise

    print("login: usuario %s cadastrado por %s" % (usuario, origem))
    # O cadastro também é tráfego: entra como requisição comum, e é por isso
    # que cadastrar cem usuários seguidos acenderia a regra de alto volume.
    avisar("requisicao", origem, usuario, rota="/register")
    return comum.resposta(201, {"usuario": usuario, "criado": True})


# -------------------------------------------------------------------- login
def entrar(usuario, senha, origem):
    item = usuarios.get_item(Key={"usuario": usuario}).get("Item")
    certa = bool(item) and confere(senha, item.get("senha"))

    if certa:
        vigiado = avisar("login_ok", origem, usuario)
        print("login: %s entrou (origem %s)" % (usuario, origem))
        return comum.resposta(
            200,
            {
                "entrou": True,
                "usuario": usuario,
                "origem": origem,
                "vigiado": vigiado,
            },
        )

    vigiado = avisar("login_falho", origem, usuario)
    print("login: senha errada para %s (origem %s)" % (usuario, origem))
    # Mesma resposta para senha errada e para usuário inexistente: do lado de
    # fora as duas situações são indistinguíveis, de propósito.
    return comum.resposta(
        401,
        {
            "entrou": False,
            "erro": "usuário ou senha incorretos",
            "origem": origem,
            "vigiado": vigiado,
        },
    )


# ------------------------------------------------------------------ entrada
def handler(event, context):
    metodo = (event or {}).get("httpMethod", "POST").upper()
    if metodo == "OPTIONS":
        return comum.resposta(204, {})

    try:
        corpo = corpo_do_pedido(event)
    except (ValueError, TypeError) as erro:
        return comum.resposta(400, {"erro": "JSON inválido", "detalhe": str(erro)})

    usuario = str(corpo.get("usuario") or "").strip().lower()
    senha = str(corpo.get("senha") or "")
    if not usuario or not senha:
        return comum.resposta(400, {"erro": "informe usuário e senha"})

    origem = ip_de_origem(event)
    qual = rota(event)

    try:
        if qual == "register":
            return cadastrar(usuario, senha, origem)
        return entrar(usuario, senha, origem)
    except Exception as erro:  # pragma: no cover
        print("login: falhou: %s" % erro)
        return comum.resposta(500, {"erro": "não foi possível atender"})
