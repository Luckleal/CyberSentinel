# -*- coding: utf-8 -*-
"""Lambda de ingestão — passo 2 e 3 do caminho de um evento (slide 04).

Guarda o evento bruto no S3, põe na fila e responde na hora. Não analisa
nada: quem responde à API não espera pela análise (desacoplamento, slide 13).

De propósito, esta função é permissiva. Ela aceita o evento como ele vem e
só completa o que falta (um id, o horário, a origem). A conferência rigorosa
é da Lambda de análise — é lá que um evento com defeito precisa falhar para
ir à fila de erros (teste 4 do slide 15).
"""

import base64
import json
import os
import sys
import uuid

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import comum  # noqa: E402

BUCKET = os.environ["BUCKET"]
FILA_EVENTOS = os.environ["FILA_EVENTOS"]

s3 = comum.cliente("s3")
sqs = comum.cliente("sqs")

_url_fila = None


def url_fila():
    global _url_fila
    if _url_fila is None:
        _url_fila = sqs.get_queue_url(QueueName=FILA_EVENTOS)["QueueUrl"]
    return _url_fila


def corpo_do_pedido(event):
    bruto = event.get("body")
    if bruto is None:
        return None
    if event.get("isBase64Encoded"):
        bruto = base64.b64decode(bruto).decode("utf-8")
    return json.loads(bruto)


def ip_de_origem(event):
    try:
        return event["requestContext"]["identity"]["sourceIp"]
    except (KeyError, TypeError):
        return None


def completar(evento, ip):
    """Completa só o que não foi informado. Nada é corrigido."""
    if not isinstance(evento, dict):
        raise ValueError("cada evento precisa ser um objeto JSON")
    pronto = dict(evento)
    if not pronto.get("event_id"):
        pronto["event_id"] = str(uuid.uuid4())
    if not pronto.get("horario"):
        pronto["horario"] = comum.agora_iso()
    if not pronto.get("origem") and ip:
        pronto["origem"] = ip
    pronto["recebido_em"] = comum.agora_iso()
    return pronto


def guardar_no_s3(evento):
    agora = comum.agora()
    chave = "eventos/%s/%s.json" % (
        agora.strftime("%Y/%m/%d/%H"),
        evento["event_id"],
    )
    s3.put_object(
        Bucket=BUCKET,
        Key=chave,
        Body=json.dumps(evento, ensure_ascii=False).encode("utf-8"),
        ContentType="application/json",
    )
    return chave


def enfileirar(evento):
    sqs.send_message(
        QueueUrl=url_fila(),
        MessageBody=json.dumps(evento, ensure_ascii=False),
    )


def handler(event, context):
    metodo = (event or {}).get("httpMethod", "POST").upper()
    if metodo == "OPTIONS":
        return comum.resposta(204, {})

    try:
        corpo = corpo_do_pedido(event)
    except (ValueError, TypeError) as erro:
        return comum.resposta(400, {"erro": "JSON inválido", "detalhe": str(erro)})

    if corpo is None:
        return comum.resposta(400, {"erro": "corpo vazio"})

    # Aceita um evento ou uma lista de eventos. A lista serve ao painel, que
    # precisa disparar centenas de requisições de uma vez na demonstração.
    lote = corpo if isinstance(corpo, list) else [corpo]
    if not lote:
        return comum.resposta(400, {"erro": "lista de eventos vazia"})
    if len(lote) > 500:
        return comum.resposta(413, {"erro": "no máximo 500 eventos por pedido"})

    ip = ip_de_origem(event)
    aceitos = []
    for cru in lote:
        try:
            evento = completar(cru, ip)
        except ValueError as erro:
            return comum.resposta(400, {"erro": str(erro)})
        chave = guardar_no_s3(evento)
        enfileirar(evento)
        aceitos.append({"event_id": evento["event_id"], "s3": chave})
        print(
            "ingestao: aceito event_id=%s tipo=%s origem=%s"
            % (evento["event_id"], cru.get("tipo"), evento.get("origem"))
        )

    # 202: foi recebido e vai ser analisado. Não é 200 porque a análise
    # ainda não aconteceu (consistência eventual, slide 13).
    return comum.resposta(202, {"recebidos": len(aceitos), "eventos": aceitos})
