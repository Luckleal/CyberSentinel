# -*- coding: utf-8 -*-
"""Limpa o quadro: esvazia as filas e apaga as tabelas.

Serve para começar uma demonstração com a tela em branco, sem derrubar o
ambiente — `docker compose restart localstack` refaria tudo, mas leva um
minuto e perde o aquecimento das funções.

Exemplos:

    python tests/limpar.py
    python tests/limpar.py --so-tabelas
    python tests/limpar.py --com-usuarios

Isto apaga dados do LocalStack, que é um ambiente descartável. Nada aqui
toca numa conta de verdade da AWS: o endereço é sempre `localhost:4566`.
"""

import argparse
import sys
import time

import apoio

TABELAS = (
    apoio.TABELA_INCIDENTES,
    apoio.TABELA_CONTADORES,
    apoio.TABELA_PROCESSADOS,
)

# A tabela de usuários fica de fora por omissão. Limpar o quadro no meio da
# apresentação não deveria apagar o usuário que acabou de ser cadastrado na
# tela de login — quem quiser zerar isso também pede `--com-usuarios`.
FILAS = (apoio.FILA_EVENTOS, apoio.FILA_ALERTAS, apoio.FILA_ERROS)


def esvaziar_filas(limite=75.0, quieto=False):
    """Tira o que sobrou nas filas, recebendo e apagando mensagem a mensagem.

    Não dá para usar `purge_queue` aqui: a purga vale por até 60 segundos e
    engole também o que for enviado logo depois dela. Numa gravação ou numa
    demonstração isso significa mandar eventos que simplesmente somem.

    Depois de esvaziar, espera a análise terminar o que já estava em voo —
    senão ela volta a gravar incidentes da rodada anterior em cima da tela
    recém-limpa.
    """
    sqs = apoio.cliente("sqs")
    urls = {fila: apoio.url_fila(fila) for fila in FILAS}

    tiradas = 0
    fim = time.time() + limite
    while time.time() < fim:
        nesta_volta = 0
        for url in urls.values():
            while True:
                lote = sqs.receive_message(
                    QueueUrl=url, MaxNumberOfMessages=10, WaitTimeSeconds=1
                ).get("Messages", [])
                if not lote:
                    break
                sqs.delete_message_batch(
                    QueueUrl=url,
                    Entries=[
                        {"Id": str(i), "ReceiptHandle": m["ReceiptHandle"]}
                        for i, m in enumerate(lote)
                    ],
                )
                nesta_volta += len(lote)
        tiradas += nesta_volta

        atributos = sqs.get_queue_attributes(
            QueueUrl=urls[apoio.FILA_EVENTOS],
            AttributeNames=[
                "ApproximateNumberOfMessages",
                "ApproximateNumberOfMessagesNotVisible",
            ],
        )["Attributes"]
        em_voo = int(atributos["ApproximateNumberOfMessagesNotVisible"])
        parada = int(atributos["ApproximateNumberOfMessages"])

        if nesta_volta == 0 and em_voo == 0 and parada == 0:
            time.sleep(4)  # folga para a última gravação chegar ao DynamoDB
            if not quieto:
                print("   filas               %d mensagens tiradas" % tiradas)
            return tiradas
        time.sleep(2)

    print("   filas               ainda havia mensagens depois de %gs" % limite)
    return tiradas


def limpar_tabelas(quieto=False, usuarios=False):
    """Apaga tudo das tabelas, item a item.

    Não existe TRUNCATE no DynamoDB: ou se apaga a tabela e se cria de novo,
    ou se varre e apaga. Como são tabelas de demonstração, varrer é suficiente
    e não mexe no índice nem no TTL.
    """
    dynamo = apoio.cliente("dynamodb")
    total = 0
    alvos = TABELAS + ((apoio.TABELA_USUARIOS,) if usuarios else ())
    for tabela in alvos:
        chaves = [
            k["AttributeName"]
            for k in dynamo.describe_table(TableName=tabela)["Table"]["KeySchema"]
        ]
        apagados, inicio = 0, None
        while True:
            pedido = {"TableName": tabela, "ProjectionExpression": ",".join(chaves)}
            if inicio:
                pedido["ExclusiveStartKey"] = inicio
            pagina = dynamo.scan(**pedido)
            for item in pagina.get("Items", []):
                dynamo.delete_item(TableName=tabela, Key={c: item[c] for c in chaves})
                apagados += 1
            inicio = pagina.get("LastEvaluatedKey")
            if not inicio:
                break
        total += apagados
        if not quieto:
            print("   %-20s%d itens apagados" % (tabela, apagados))
    return total


def limpar(filas=True, tabelas=True, quieto=False, usuarios=False):
    """A ordem importa: primeiro as filas, depois as tabelas.

    Ao contrário, a análise ainda estaria processando o que estava na fila e
    gravaria incidentes novos logo depois de as tabelas terem sido apagadas.
    """
    if filas:
        esvaziar_filas(quieto=quieto)
    if tabelas:
        limpar_tabelas(quieto=quieto, usuarios=usuarios)


def main(argv=None):
    p = argparse.ArgumentParser(
        description="Esvazia as filas e apaga as tabelas do ambiente local."
    )
    p.add_argument("--so-filas", action="store_true", help="não mexer nas tabelas")
    p.add_argument("--so-tabelas", action="store_true", help="não mexer nas filas")
    p.add_argument(
        "--com-usuarios",
        action="store_true",
        help="apagar também os usuários cadastrados na tela de login",
    )
    a = p.parse_args(argv)

    print("limpando o quadro (%s)" % apoio.ENDPOINT)
    limpar(
        filas=not a.so_tabelas,
        tabelas=not a.so_filas,
        usuarios=a.com_usuarios,
    )
    print("pronto.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
