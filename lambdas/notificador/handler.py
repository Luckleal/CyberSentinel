# -*- coding: utf-8 -*-
"""Lambda notificadora — um dos dois assinantes do topico SNS (slide 09).

O alerta chega ao mesmo tempo aqui e na fila-alertas. Esta funcao e o lado
"quem avisa": registra o alerta de forma legivel e guarda o aviso no S3,
que e onde ficam os relatorios (slide 05).

Quem publica o alerta nao sabe que esta funcao existe. Para avisar mais
alguem (e-mail, webhook, Slack), basta mais um assinante no mesmo topico:
nada muda na analise. E o desacoplamento do slide 13.
"""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import comum  # noqa: E402

BUCKET = os.environ["BUCKET"]

s3 = comum.cliente("s3")

SIMBOLO = {"alto": "[ALTO]", "medio": "[MEDIO]", "baixo": "[baixo]"}


def guardar_relatorio(alerta):
    agora = comum.agora()
    chave = "relatorios/%s/%s.json" % (
        agora.strftime("%Y/%m/%d"),
        alerta.get("incidente_id", agora.strftime("%H%M%S%f")).replace("#", "_"),
    )
    s3.put_object(
        Bucket=BUCKET,
        Key=chave,
        Body=json.dumps(alerta, ensure_ascii=False, indent=2).encode("utf-8"),
        ContentType="application/json",
    )
    return chave


def handler(event, context):
    registros = (event or {}).get("Records", [])
    for registro in registros:
        bruto = registro.get("Sns", {}).get("Message", "{}")
        try:
            alerta = json.loads(bruto)
        except ValueError:
            # Um aviso que nao seja JSON ainda e um aviso: registra e segue.
            print("notificador: aviso em texto puro: %s" % bruto)
            continue

        print(
            "notificador: %s origem=%s regra=%s total=%s minuto=%s motivo=%s"
            % (
                SIMBOLO.get(alerta.get("nivel"), "[?]"),
                alerta.get("origem"),
                alerta.get("regra"),
                alerta.get("total"),
                alerta.get("minuto"),
                alerta.get("motivo"),
            )
        )
        chave = guardar_relatorio(alerta)
        print("notificador: relatorio em s3://%s/%s" % (BUCKET, chave))

    return {"avisos": len(registros)}
