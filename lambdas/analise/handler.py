# -*- coding: utf-8 -*-
"""Lambda de análise — passos 4 e 5 do caminho de um evento (slide 04).

Lê a fila, conta os eventos de cada origem dentro de um minuto, decide o
risco pelos limiares do slide 11, grava o incidente no DynamoDB e publica o
alerta no SNS.

Ao contrário da ingestão, esta função é rigorosa: um evento com defeito
levanta exceção. O SQS devolve a mensagem, a função tenta de novo e, depois
de três falhas, a mensagem vai para a fila de erros (slide 10, teste 4).

A ordem dentro de cada mensagem é:
    conferir  ->  reivindicar (idempotência)  ->  processar
Se fosse ao contrário, um evento com defeito seria marcado como processado na
primeira tentativa e as duas tentativas seguintes o ignorariam em silêncio:
ele nunca chegaria à fila de erros. Quando o processamento falha, a marca é
apagada antes de a exceção subir.
"""

import json
import os
import sys

from botocore.exceptions import ClientError

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import comum  # noqa: E402

TABELA_CONTADORES = os.environ["TABELA_CONTADORES"]
TABELA_PROCESSADOS = os.environ["TABELA_PROCESSADOS"]
TABELA_INCIDENTES = os.environ["TABELA_INCIDENTES"]
TOPICO = os.environ["TOPICO"]

# Registrar também o risco baixo (3 ou 4 senhas erradas). O slide 11 diz que
# nesse caso o risco é baixo e o evento "só fica registrado" — fica no
# histórico, sem alerta. Quem preferir o painel apenas com médio e alto
# põe 0 nesta variável.
REGISTRAR_BAIXO = os.environ.get("REGISTRAR_BAIXO", "1") not in ("0", "", "nao")

dynamo = comum.recurso("dynamodb")
sns = comum.cliente("sns")

contadores = dynamo.Table(TABELA_CONTADORES)
processados = dynamo.Table(TABELA_PROCESSADOS)
incidentes = dynamo.Table(TABELA_INCIDENTES)

_arn_topico = None


def arn_topico():
    global _arn_topico
    if _arn_topico is None:
        for pagina in sns.get_paginator("list_topics").paginate():
            for t in pagina["Topics"]:
                if t["TopicArn"].rsplit(":", 1)[-1] == TOPICO:
                    _arn_topico = t["TopicArn"]
                    break
        if _arn_topico is None:
            raise RuntimeError("tópico %s não encontrado" % TOPICO)
    return _arn_topico


def condicao_recusada(erro):
    return erro.response["Error"]["Code"] == "ConditionalCheckFailedException"


# ------------------------------------------------------------------ conferência
def conferir(corpo):
    """Devolve o evento conferido ou levanta ValueError."""
    if not isinstance(corpo, dict):
        raise ValueError("evento não é um objeto JSON")

    event_id = corpo.get("event_id")
    if not isinstance(event_id, str) or not event_id.strip():
        raise ValueError("event_id ausente ou inválido")

    tipo = corpo.get("tipo")
    if tipo not in comum.TIPOS:
        raise ValueError("tipo desconhecido: %r" % (tipo,))

    origem = corpo.get("origem")
    if not isinstance(origem, str) or not origem.strip():
        raise ValueError("origem ausente ou inválida")

    minuto = comum.minuto_de(corpo.get("horario"))

    return {
        "event_id": event_id.strip(),
        "tipo": tipo,
        "origem": origem.strip(),
        "usuario": corpo.get("usuario"),
        "rota": corpo.get("rota"),
        "minuto": minuto,
        "horario": corpo.get("horario"),
    }


# ----------------------------------------------------------------- idempotência
def reivindicar(event_id):
    """Marca o evento como processado. False se ele já tinha sido visto.

    A gravação condicional é atômica: se duas invocações chegarem ao mesmo
    tempo com o mesmo event_id, só uma consegue gravar (slide 10).
    """
    try:
        processados.put_item(
            Item={
                "event_id": event_id,
                "processado_em": comum.agora_iso(),
                "expira_em": comum.expira_em(),
            },
            ConditionExpression="attribute_not_exists(event_id)",
        )
        return True
    except ClientError as erro:
        if condicao_recusada(erro):
            return False
        raise


def liberar(event_id):
    try:
        processados.delete_item(Key={"event_id": event_id})
    except ClientError as erro:  # pragma: no cover
        print("analise: nao foi possivel liberar %s: %s" % (event_id, erro))


# --------------------------------------------------------------------- contagem
def somar(origem, regra, minuto):
    """Soma 1 ao contador do minuto e devolve o total.

    ADD com ReturnValues=UPDATED_NEW: o DynamoDB soma e devolve o valor novo
    numa única operação, então duas invocações simultâneas nunca leem o mesmo
    total nem perdem uma contagem.
    """
    chave = "%s#%s#%s" % (origem, regra, minuto)
    resposta = contadores.update_item(
        Key={"chave": chave},
        # "total" e "minuto" sao palavras reservadas do DynamoDB (TOTAL, MINUTE):
        # por isso entram como apelidos #t e #m.
        UpdateExpression=(
            "ADD #t :um"
            " SET origem = :o, regra = :r, #m = :min, expira_em = :e"
        ),
        ExpressionAttributeNames={"#t": "total", "#m": "minuto"},
        ExpressionAttributeValues={
            ":um": 1,
            ":o": origem,
            ":r": regra,
            ":min": minuto,
            ":e": comum.expira_em(),
        },
        ReturnValues="UPDATED_NEW",
    )
    return int(resposta["Attributes"]["total"])


def total_de(origem, regra, minuto):
    chave = "%s#%s#%s" % (origem, regra, minuto)
    item = contadores.get_item(Key={"chave": chave}, ConsistentRead=True).get("Item")
    return int(item["total"]) if item and "total" in item else 0


# -------------------------------------------------------------------- incidente
def registrar(evento, regra, nivel, total, motivo):
    """Abre o incidente, eleva o nível se já existia e alerta uma única vez.

    A chave é origem#regra#minuto — sem o nível. A mesma origem violando a
    mesma regra no mesmo minuto é UM incidente, cujo nível sobe de médio para
    alto conforme a contagem cresce. É o que faz 10 senhas erradas darem um
    incidente alto e um alerta, como pede o teste 2 do slide 15, em vez de
    dois incidentes e dois alertas.
    """
    origem = evento["origem"]
    minuto = evento["minuto"]
    incidente_id = "%s#%s#%s" % (origem, regra, minuto)
    ordem = comum.ORDEM[nivel]
    agora = comum.agora_iso()

    item = {
        "incidente_id": incidente_id,
        "particao": "TODOS",  # partição fixa do índice por_data
        "criado_em": agora,
        "atualizado_em": agora,
        "origem": origem,
        "regra": regra,
        "minuto": minuto,
        "nivel": nivel,
        "ordem": ordem,
        "total": total,
        "motivo": motivo,
        "usuario": evento.get("usuario"),
        "alertado": False,
        "eventos": 1,
    }

    try:
        incidentes.put_item(
            Item=item, ConditionExpression="attribute_not_exists(incidente_id)"
        )
        print("analise: incidente aberto %s nivel=%s" % (incidente_id, nivel))
    except ClientError as erro:
        if not condicao_recusada(erro):
            raise
        # Já existia: eleva o nível só se o novo for mais grave.
        try:
            incidentes.update_item(
                Key={"incidente_id": incidente_id},
                UpdateExpression=(
                    "SET nivel = :n, #o = :ordem, #t = :total, motivo = :mo,"
                    " atualizado_em = :a ADD eventos :um"
                ),
                ConditionExpression="#o < :ordem",
                ExpressionAttributeNames={"#o": "ordem", "#t": "total"},
                ExpressionAttributeValues={
                    ":n": nivel,
                    ":ordem": ordem,
                    ":total": total,
                    ":mo": motivo,
                    ":a": agora,
                    ":um": 1,
                },
            )
            print("analise: incidente elevado %s para %s" % (incidente_id, nivel))
        except ClientError as erro2:
            if not condicao_recusada(erro2):
                raise
            # Mesmo nível ou menor: só atualiza a contagem.
            incidentes.update_item(
                Key={"incidente_id": incidente_id},
                UpdateExpression=(
                    "SET #t = :total, atualizado_em = :a ADD eventos :um"
                ),
                ExpressionAttributeNames={"#t": "total"},
                ExpressionAttributeValues={
                    ":total": total,
                    ":a": agora,
                    ":um": 1,
                },
            )

    # Médio e alto geram alerta (slide 11); baixo só fica registrado.
    if nivel in ("medio", "alto"):
        alertar_uma_vez(incidente_id, origem, regra, minuto, nivel, total, motivo)


def alertar_uma_vez(incidente_id, origem, regra, minuto, nivel, total, motivo):
    """Publica no SNS no máximo uma vez por incidente.

    A gravação condicional sobre "alertado" é o que garante isso: quem
    conseguir virar a marca de false para true é quem publica. Vale também
    quando o incidente sobe de médio para alto — o alerta já saiu, não sai
    de novo.
    """
    try:
        incidentes.update_item(
            Key={"incidente_id": incidente_id},
            UpdateExpression="SET alertado = :v, alertado_em = :a",
            ConditionExpression="alertado = :f",
            ExpressionAttributeValues={
                ":v": True,
                ":f": False,
                ":a": comum.agora_iso(),
            },
        )
    except ClientError as erro:
        if condicao_recusada(erro):
            return  # já alertado
        raise

    alerta = {
        "incidente_id": incidente_id,
        "origem": origem,
        "regra": regra,
        "minuto": minuto,
        "nivel": nivel,
        "total": total,
        "motivo": motivo,
        "em": comum.agora_iso(),
    }
    sns.publish(
        TopicArn=arn_topico(),
        Subject="CyberSentinel: risco %s em %s" % (nivel, origem),
        Message=json.dumps(alerta, ensure_ascii=False),
    )
    print("analise: alerta publicado %s" % incidente_id)


# ----------------------------------------------------------------------- regras
def avaliar(evento):
    origem = evento["origem"]
    minuto = evento["minuto"]
    tipo = evento["tipo"]

    # Alto volume: todo evento que entra é uma requisição à API.
    total = somar(origem, "alto_volume", minuto)
    nivel = comum.nivel_para("alto_volume", total)
    if nivel:
        registrar(
            evento,
            "alto_volume",
            nivel,
            total,
            "%d requisicoes em um minuto" % total,
        )

    # Força bruta: senhas erradas.
    if tipo == "login_falho":
        falhas = somar(origem, "forca_bruta", minuto)
        nivel = comum.nivel_para("forca_bruta", falhas)
        if nivel == "baixo" and not REGISTRAR_BAIXO:
            nivel = None
        if nivel:
            registrar(
                evento,
                "forca_bruta",
                nivel,
                falhas,
                "%d senhas erradas em um minuto" % falhas,
            )

    # Conta comprometida: login certo depois de 5 senhas erradas. Sempre alto.
    # Olha o minuto corrente e, se ali ainda não houver 5, o minuto anterior:
    # uma sequência de erros que termina em acerto costuma cruzar a virada do
    # minuto. O limiar é o mesmo do slide 11.
    if tipo == "login_ok":
        limiar = comum.REGRAS["forca_bruta"]["medio"]
        falhas = total_de(origem, "forca_bruta", minuto)
        if falhas < limiar:
            anterior = total_de(
                origem, "forca_bruta", comum.minuto_anterior(minuto)
            )
            falhas = max(falhas, anterior)
        if falhas >= limiar:
            registrar(
                evento,
                "conta_comprometida",
                "alto",
                falhas,
                "login aceito depois de %d senhas erradas" % falhas,
            )

    # Acesso suspeito: rota de admin a partir de origem desconhecida. Médio.
    if tipo == "acesso_admin" and origem not in comum.origens_conhecidas():
        registrar(
            evento,
            "acesso_suspeito",
            "medio",
            1,
            "rota de admin a partir de origem desconhecida",
        )


# ---------------------------------------------------------------------- entrada
def processar(mensagem):
    corpo = json.loads(mensagem)  # JSON inválido -> exceção -> fila de erros
    evento = conferir(corpo)

    if not reivindicar(evento["event_id"]):
        print("analise: event_id %s repetido, ignorado" % evento["event_id"])
        return

    try:
        avaliar(evento)
    except Exception:
        # A marca de processado só vale se o processamento terminou. Sem isto,
        # a tentativa seguinte veria o evento como já processado.
        liberar(evento["event_id"])
        raise


def handler(event, context):
    registros = (event or {}).get("Records", [])
    for registro in registros:
        processar(registro["body"])
    return {"processados": len(registros)}
