# -*- coding: utf-8 -*-
"""Peças que as quatro Lambdas compartilham.

O mesmo código boto3 da AWS de verdade; só o endereço muda (slide 06).
"""

import datetime
import json
import os
import time

import boto3
from botocore.config import Config

REGIAO = os.environ.get("AWS_DEFAULT_REGION", "us-east-1")

# Níveis em ordem, para saber quando um incidente sobe de nível.
ORDEM = {"baixo": 1, "medio": 2, "alto": 3}

# Tipos de evento que o sistema entende.
TIPOS = {"login_falho", "login_ok", "requisicao", "acesso_admin"}

# Limiares do slide 11 — mesma origem, dentro de um minuto.
#   regra          baixo  medio  alto
REGRAS = {
    "forca_bruta": {"baixo": 3, "medio": 5, "alto": 10},
    "alto_volume": {"medio": 100, "alto": 200},
}


def endereco():
    """Onde o LocalStack responde.

    Dentro de uma Lambda o LocalStack injeta AWS_ENDPOINT_URL (ou, em versões
    mais antigas, LOCALSTACK_HOSTNAME). Fora dele, localhost:4566.
    """
    url = os.environ.get("AWS_ENDPOINT_URL")
    if url:
        return url
    host = os.environ.get("LOCALSTACK_HOSTNAME", "localhost")
    return "http://%s:4566" % host


_CONFIG = Config(
    retries={"max_attempts": 3, "mode": "standard"},
    connect_timeout=3,
    read_timeout=10,
)


def cliente(servico):
    return boto3.client(
        servico, endpoint_url=endereco(), region_name=REGIAO, config=_CONFIG
    )


def recurso(servico):
    return boto3.resource(
        servico, endpoint_url=endereco(), region_name=REGIAO, config=_CONFIG
    )


def agora():
    return datetime.datetime.now(datetime.timezone.utc)


def agora_iso():
    return agora().replace(microsecond=0).isoformat()


def minuto_de(horario):
    """A janela de um minuto à qual o evento pertence: '2026-11-29T14:05'.

    Recebe o horário em ISO 8601. Levanta ValueError se não der para ler —
    é de propósito: a análise é rigorosa e um evento com horário inválido
    precisa falhar para acabar na fila de erros.
    """
    if not isinstance(horario, str) or len(horario) < 16:
        raise ValueError("horario inválido: %r" % (horario,))
    texto = horario.replace("Z", "+00:00")
    quando = datetime.datetime.fromisoformat(texto)
    if quando.tzinfo is None:
        quando = quando.replace(tzinfo=datetime.timezone.utc)
    quando = quando.astimezone(datetime.timezone.utc)
    return quando.strftime("%Y-%m-%dT%H:%M")


def minuto_anterior(minuto):
    quando = datetime.datetime.strptime(minuto, "%Y-%m-%dT%H:%M")
    return (quando - datetime.timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M")


def expira_em(segundos=900):
    """Instante em que o DynamoDB pode apagar o item (TTL).

    Contador e marca de idempotência só valem dentro da janela do minuto;
    15 minutos é folga de sobra.
    """
    return int(time.time()) + segundos


def nivel_para(regra, total):
    """Nível de risco de uma contagem, conforme os limiares do slide 11."""
    limiares = REGRAS[regra]
    for nivel in ("alto", "medio", "baixo"):
        limiar = limiares.get(nivel)
        if limiar is not None and total >= limiar:
            return nivel
    return None


def origens_conhecidas():
    bruto = os.environ.get("ORIGENS_CONHECIDAS", "")
    return {p.strip() for p in bruto.split(",") if p.strip()}


# ---------------------------------------------------------------- HTTP
# O painel roda em :8080 e a API em :4566: são origens diferentes, então o
# navegador exige estes cabeçalhos.
CABECALHOS = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
}


class _Json(json.JSONEncoder):
    def default(self, o):
        import decimal

        if isinstance(o, decimal.Decimal):
            return int(o) if o == o.to_integral_value() else float(o)
        return super(_Json, self).default(o)


def resposta(codigo, corpo):
    return {
        "statusCode": codigo,
        "headers": dict(CABECALHOS),
        "body": json.dumps(corpo, ensure_ascii=False, cls=_Json),
    }
