# -*- coding: utf-8 -*-
"""Peças compartilhadas pelo gerador de tráfego e pelos testes.

Nada aqui conhece as regras de detecção: isso é só da Lambda de análise.
Este módulo sabe montar eventos, mandá-los pela API e ler o resultado no
DynamoDB, no SQS e no S3 — exatamente o que o slide 15 pede para conferir.
"""

import json
import os
import random
import time
import urllib.error
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

ENDPOINT = os.environ.get("ENDPOINT", "http://localhost:4566")
API_ID = os.environ.get("API_ID", "cyber01")
API_STAGE = os.environ.get("API_STAGE", "prod")
API = os.environ.get(
    "API",
    "%s/restapis/%s/%s/_user_request_" % (ENDPOINT, API_ID, API_STAGE),
)

FILA_EVENTOS = os.environ.get("FILA_EVENTOS", "fila-eventos")
FILA_ALERTAS = os.environ.get("FILA_ALERTAS", "fila-alertas")
FILA_ERROS = os.environ.get("FILA_ERROS", "fila-erros")
BUCKET = os.environ.get("BUCKET", "cybersentinel-eventos")
TABELA_INCIDENTES = os.environ.get("TABELA_INCIDENTES", "Incidentes")
TABELA_CONTADORES = os.environ.get("TABELA_CONTADORES", "Contadores")
TABELA_PROCESSADOS = os.environ.get("TABELA_PROCESSADOS", "EventosProcessados")
TABELA_USUARIOS = os.environ.get("TABELA_USUARIOS", "Usuarios")

# Origens que o sistema já conhece — as mesmas do .env.
CONHECIDAS = ["10.0.0.1", "10.0.0.2", "192.168.0.10"]

USUARIOS = ["ana", "bruno", "carla", "diego", "admin"]

REGRAS = ["forca_bruta", "alto_volume", "conta_comprometida", "acesso_suspeito"]


# --------------------------------------------------------------------- boto3
def cliente(servico):
    import boto3

    return boto3.client(
        servico,
        endpoint_url=ENDPOINT,
        region_name=os.environ.get("AWS_DEFAULT_REGION", "us-east-1"),
        aws_access_key_id=os.environ.get("AWS_ACCESS_KEY_ID", "test"),
        aws_secret_access_key=os.environ.get("AWS_SECRET_ACCESS_KEY", "test"),
    )


def recurso(servico):
    import boto3

    return boto3.resource(
        servico,
        endpoint_url=ENDPOINT,
        region_name=os.environ.get("AWS_DEFAULT_REGION", "us-east-1"),
        aws_access_key_id=os.environ.get("AWS_ACCESS_KEY_ID", "test"),
        aws_secret_access_key=os.environ.get("AWS_SECRET_ACCESS_KEY", "test"),
    )


_cache = {}


def url_fila(nome):
    if nome not in _cache:
        _cache[nome] = cliente("sqs").get_queue_url(QueueName=nome)["QueueUrl"]
    return _cache[nome]


def tabela(nome):
    chave = "tabela:" + nome
    if chave not in _cache:
        _cache[chave] = recurso("dynamodb").Table(nome)
    return _cache[chave]


# -------------------------------------------------------------------- eventos
def agora_iso():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def minuto_de(horario):
    texto = horario.replace("Z", "+00:00")
    quando = datetime.fromisoformat(texto).astimezone(timezone.utc)
    return quando.strftime("%Y-%m-%dT%H:%M")


def ip_de_teste():
    """Um IP novo a cada execução, dentro da faixa reservada a documentação.

    Cada teste usa a sua própria origem: assim duas execuções seguidas nunca
    somam contadores uma na outra, e o resultado é sempre limpo.
    """
    return "203.0.113.%d" % random.randint(10, 250)


def evento(tipo, origem, horario, **extra):
    e = {
        "event_id": str(uuid.uuid4()),
        "tipo": tipo,
        "origem": origem,
        "usuario": extra.pop("usuario", random.choice(USUARIOS)),
        # O horário vai preso ao instante em que o lote é montado: assim todos
        # os eventos caem na MESMA janela de um minuto, mesmo que a análise
        # termine depois da virada do minuto. É o que torna o teste repetível.
        "horario": horario,
    }
    e.update(extra)
    return e


# --------------------------------------------------------------------- perfis
def perfil_normal(origens, horario):
    """20 eventos comuns, de origens conhecidas (teste 1).

    Nenhuma origem chega a 3 senhas erradas e o total fica muito abaixo de
    100 requisições: nada deve virar incidente.
    """
    lote = []
    for i in range(20):
        origem = origens[i % len(origens)]
        if i % 10 == 0:
            tipo = "login_falho"
        elif i % 3 == 0:
            tipo = "login_ok"
        else:
            tipo = "requisicao"
        lote.append(evento(tipo, origem, horario, rota="/relatorios"))
    return lote


def perfil_forca_bruta(origem, horario, quantidade=10):
    """Senhas erradas seguidas, da mesma origem, no mesmo minuto (teste 2)."""
    return [
        evento("login_falho", origem, horario, usuario="admin")
        for _ in range(quantidade)
    ]


def perfil_alto_volume(origem, horario, quantidade=200):
    """Requisições em rajada, da mesma origem, no mesmo minuto (teste 3)."""
    return [
        evento("requisicao", origem, horario, rota="/api/dados")
        for _ in range(quantidade)
    ]


def perfil_conta_comprometida(origem, horario):
    """Seis senhas erradas e depois um login aceito."""
    lote = [
        evento("login_falho", origem, horario, usuario="admin") for _ in range(6)
    ]
    lote.append(evento("login_ok", origem, horario, usuario="admin"))
    return lote


def perfil_acesso_suspeito(origem, horario):
    """Rota de admin a partir de uma origem que o sistema não conhece."""
    return [evento("acesso_admin", origem, horario, rota="/admin", usuario="admin")]


def perfil_defeito(origem, horario):
    """Evento com defeito (teste 4).

    O tipo não existe no sistema. A ingestão aceita — ela é permissiva de
    propósito — e a análise recusa. Depois de três tentativas a mensagem vai
    para a fila de erros.
    """
    return [
        {
            "event_id": str(uuid.uuid4()),
            "tipo": "evento_que_nao_existe",
            "origem": origem,
            "horario": horario,
        }
    ]


def perfil_repetido(origem, horario):
    """O mesmo evento duas vezes, com o mesmo event_id (teste 5)."""
    e = evento("acesso_admin", origem, horario, rota="/admin", usuario="admin")
    return [e, json.loads(json.dumps(e))]


PERFIS = {
    "normal": lambda o, h: perfil_normal(CONHECIDAS, h),
    "forca-bruta": perfil_forca_bruta,
    "alto-volume": perfil_alto_volume,
    "conta-comprometida": perfil_conta_comprometida,
    "acesso-suspeito": perfil_acesso_suspeito,
    "defeito": perfil_defeito,
    "repetido": perfil_repetido,
}


# ----------------------------------------------------------------------- envio
def postar(corpo, api=None, tempo=30):
    dados = json.dumps(corpo, ensure_ascii=False).encode("utf-8")
    pedido = urllib.request.Request(
        (api or API) + "/events",
        data=dados,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(pedido, timeout=tempo) as resposta:
        return resposta.status, json.loads(resposta.read().decode("utf-8"))


def enviar(lote, api=None, lote_por_pedido=1, paralelo=16):
    """Manda os eventos pela API.

    lote_por_pedido=1 é o caso fiel: uma requisição HTTP por evento, que é o
    que o slide 15 quer dizer com "200 requisições". Valores maiores agrupam
    vários eventos num pedido só, útil quando o que importa é a velocidade.
    """
    pedidos = [
        lote[i : i + lote_por_pedido]
        for i in range(0, len(lote), lote_por_pedido)
    ]

    def manda(pedido):
        corpo = pedido[0] if len(pedido) == 1 else pedido
        codigo, resposta = postar(corpo, api=api)
        return codigo, len(pedido)

    enviados = 0
    erros = []
    if paralelo <= 1 or len(pedidos) == 1:
        for pedido in pedidos:
            try:
                _, n = manda(pedido)
                enviados += n
            except (urllib.error.URLError, OSError) as erro:
                erros.append(str(erro))
    else:
        with ThreadPoolExecutor(max_workers=paralelo) as pool:
            for futuro in [pool.submit(manda, p) for p in pedidos]:
                try:
                    _, n = futuro.result()
                    enviados += n
                except (urllib.error.URLError, OSError) as erro:
                    erros.append(str(erro))
    return enviados, erros


# -------------------------------------------------------------------- leitura
def esperar(condicao, limite=90.0, intervalo=1.5, descricao=""):
    """Espera até a condição ser verdadeira. Devolve o último valor lido.

    A análise é assíncrona (consistência eventual, slide 13), então o teste
    pergunta de novo até o prazo acabar. Nunca um sleep fixo: um sleep fixo
    ou falha num computador lento ou desperdiça tempo num rápido.
    """
    fim = time.time() + limite
    valor = None
    while True:
        valor = condicao()
        if valor:
            return valor
        if time.time() >= fim:
            return valor
        time.sleep(intervalo)


def incidente(origem, regra, minuto):
    """Lê um incidente pela chave origem#regra#minuto."""
    chave = "%s#%s#%s" % (origem, regra, minuto)
    item = tabela(TABELA_INCIDENTES).get_item(
        Key={"incidente_id": chave}, ConsistentRead=True
    )
    return item.get("Item")


def incidentes_da_origem(origem, minuto):
    """Todos os incidentes daquela origem naquele minuto, por regra."""
    achados = {}
    for regra in REGRAS:
        item = incidente(origem, regra, minuto)
        if item:
            achados[regra] = item
    return achados


def contador(origem, regra, minuto):
    chave = "%s#%s#%s" % (origem, regra, minuto)
    item = tabela(TABELA_CONTADORES).get_item(
        Key={"chave": chave}, ConsistentRead=True
    ).get("Item")
    return int(item["total"]) if item and "total" in item else 0


def processado(event_id):
    item = tabela(TABELA_PROCESSADOS).get_item(
        Key={"event_id": event_id}, ConsistentRead=True
    )
    return item.get("Item")


def drenar(fila, filtro=None, tempo=2, voltas=3):
    """Tira as mensagens da fila e devolve as que interessam.

    O que não casa com o filtro volta para a fila na hora (visibilidade 0),
    para um teste não comer a mensagem de outro.
    """
    sqs = cliente("sqs")
    url = url_fila(fila)
    guardadas = []
    for _ in range(voltas):
        resposta = sqs.receive_message(
            QueueUrl=url,
            MaxNumberOfMessages=10,
            WaitTimeSeconds=tempo,
            VisibilityTimeout=2,
            MessageAttributeNames=["All"],
        )
        mensagens = resposta.get("Messages", [])
        if not mensagens:
            continue
        for m in mensagens:
            try:
                corpo = json.loads(m["Body"])
            except ValueError:
                corpo = {"_texto": m["Body"]}
            if filtro is None or filtro(corpo):
                guardadas.append(corpo)
                sqs.delete_message(QueueUrl=url, ReceiptHandle=m["ReceiptHandle"])
            else:
                sqs.change_message_visibility(
                    QueueUrl=url, ReceiptHandle=m["ReceiptHandle"], VisibilityTimeout=0
                )
    return guardadas


def alertas_de(origem):
    """Os alertas que chegaram à fila-alertas vindos daquela origem."""
    return drenar(FILA_ALERTAS, lambda a: a.get("origem") == origem)


def na_fila_de_erros(event_id, limite=120.0):
    """Espera o evento com defeito aparecer na fila de erros.

    Leva algum tempo: a análise tenta três vezes e, entre uma tentativa e
    outra, o SQS esconde a mensagem pelo tempo de visibilidade.
    """
    achado = []

    def olhar():
        achado.extend(
            drenar(FILA_ERROS, lambda e: e.get("event_id") == event_id, tempo=3)
        )
        return bool(achado)

    esperar(olhar, limite=limite, intervalo=0.5)
    return achado


def no_s3(event_id):
    """Confere que o evento bruto ficou guardado no S3."""
    s3 = cliente("s3")
    alvo = "%s.json" % event_id
    sufixo = None
    for pagina in s3.get_paginator("list_objects_v2").paginate(
        Bucket=BUCKET, Prefix="eventos/"
    ):
        for obj in pagina.get("Contents", []):
            if obj["Key"].endswith(alvo):
                sufixo = obj["Key"]
                break
        if sufixo:
            break
    return sufixo


def minuto_seguro(folga=20):
    """Devolve (horario, minuto) com garantia de caber na janela do minuto.

    Mesmo com o horário preso no evento, é bom começar um teste longo com
    alguma folga: se o segundo atual já passou de 60-folga, espera a virada.
    O relógio de referência é o do ambiente que gera os eventos.
    """
    while True:
        agora = datetime.now(timezone.utc)
        if agora.second <= 60 - folga:
            horario = agora.replace(microsecond=0).isoformat()
            return horario, minuto_de(horario)
        espera = 61 - agora.second
        print("   (esperando %d s a virada do minuto)" % espera)
        time.sleep(espera)


def proximo_minuto():
    agora = datetime.now(timezone.utc) + timedelta(minutes=1)
    return agora.replace(second=0, microsecond=0).isoformat()
