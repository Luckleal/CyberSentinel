# -*- coding: utf-8 -*-
"""Lambda de consulta — passo 6 do caminho de um evento (slide 04).

GET /incidents: devolve os incidentes mais recentes para o painel.

Usa o indice por_data, nao um scan. O indice tem particao fixa ("TODOS") e
ordenacao por criado_em, entao pegar os ultimos N e uma consulta por chave,
em tempo de milissegundos, por mais que a tabela cresca (slide 06).
"""

import os
import sys

from boto3.dynamodb.conditions import Attr, Key

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import comum  # noqa: E402

TABELA_INCIDENTES = os.environ["TABELA_INCIDENTES"]

incidentes = comum.recurso("dynamodb").Table(TABELA_INCIDENTES)

LIMITE_PADRAO = 50
LIMITE_MAXIMO = 200


def parametros(event):
    p = (event or {}).get("queryStringParameters") or {}
    return {k: v for k, v in p.items() if v not in (None, "")}


def handler(event, context):
    metodo = (event or {}).get("httpMethod", "GET").upper()
    if metodo == "OPTIONS":
        return comum.resposta(204, {})

    p = parametros(event)

    try:
        limite = int(p.get("limite", LIMITE_PADRAO))
    except ValueError:
        return comum.resposta(400, {"erro": "limite precisa ser um numero"})
    limite = max(1, min(limite, LIMITE_MAXIMO))

    filtro = None
    for campo in ("nivel", "origem", "regra", "minuto"):
        if campo in p:
            condicao = Attr(campo).eq(p[campo])
            filtro = condicao if filtro is None else filtro & condicao

    consulta = {
        "IndexName": "por_data",
        "KeyConditionExpression": Key("particao").eq("TODOS"),
        "ScanIndexForward": False,  # mais recentes primeiro
        "Limit": limite if filtro is None else min(limite * 4, 400),
    }
    if filtro is not None:
        consulta["FilterExpression"] = filtro

    try:
        resultado = incidentes.query(**consulta)
    except Exception as erro:  # pragma: no cover
        print("consulta: falhou: %s" % erro)
        return comum.resposta(500, {"erro": "nao foi possivel consultar"})

    itens = resultado.get("Items", [])[:limite]

    resumo = {"alto": 0, "medio": 0, "baixo": 0}
    alertados = 0
    for i in itens:
        nivel = i.get("nivel")
        if nivel in resumo:
            resumo[nivel] += 1
        if i.get("alertado"):
            alertados += 1

    return comum.resposta(
        200,
        {
            "incidentes": itens,
            "total": len(itens),
            "resumo": resumo,
            "alertados": alertados,
            "consultado_em": comum.agora_iso(),
        },
    )
