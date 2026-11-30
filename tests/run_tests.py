# -*- coding: utf-8 -*-
"""Plano de testes do CyberSentinel — os cinco testes do slide 15.

    1  Tráfego normal     20 eventos comuns          Nenhum incidente
    2  Força bruta        10 logins errados          Incidente Alto e um alerta
    3  Alto volume        200 requisições em 1 min   Incidente Alto
    4  Falha na análise   evento com defeito         Vai para a fila de erros
    5  Repetição          o mesmo evento 2 vezes     Um registro e um alerta

Cada teste manda eventos pela API de verdade e depois confere o resultado no
DynamoDB, no SQS e no S3 — "vamos conferir cada resultado no painel e nas
tabelas do DynamoDB", como diz o slide.

Duas escolhas que tornam o teste repetível:

  * cada teste usa uma origem nova (um IP da faixa 203.0.113.0/24), então duas
    execuções seguidas nunca somam contadores uma na outra;
  * o horário vai preso no evento, então todos os eventos de um teste caem na
    mesma janela de um minuto, mesmo que a análise termine depois da virada.

Nada de sleep fixo: o teste pergunta ao DynamoDB até o prazo acabar, porque a
análise é assíncrona (consistência eventual, slide 13).

Uso:
    python tests/run_tests.py
    python tests/run_tests.py --so 2 --so 5
    python tests/run_tests.py --rapido        (teste 3 em lotes, mais veloz)
"""

import argparse
import random
import sys
import time

import apoio

LARGURA = 74


def titulo(texto):
    print("")
    print("-" * LARGURA)
    print(texto)
    print("-" * LARGURA)


class Resultado(object):
    def __init__(self, numero, nome, esperado):
        self.numero = numero
        self.nome = nome
        self.esperado = esperado
        self.obtido = []
        self.falhas = []
        self.segundos = 0.0

    def confere(self, descricao, condicao):
        marca = "ok  " if condicao else "FALHOU"
        print("   [%s] %s" % (marca, descricao))
        if condicao:
            self.obtido.append(descricao)
        else:
            self.falhas.append(descricao)
        return bool(condicao)

    @property
    def passou(self):
        return not self.falhas


# --------------------------------------------------------------------- teste 1
def teste_1(a):
    r = Resultado(1, "Tráfego normal", "nenhum incidente")
    titulo("TESTE 1 · Tráfego normal — 20 eventos comuns")

    horario, minuto = apoio.minuto_seguro(folga=25)
    origens = []
    while len(origens) < 3:
        ip = apoio.ip_de_teste()
        if ip not in origens:
            origens.append(ip)

    lote = apoio.perfil_normal(origens, horario)
    print("   origens: %s · minuto %s" % (", ".join(origens), minuto))

    enviados, erros = apoio.enviar(lote, api=a.api, paralelo=a.paralelo)
    r.confere("a API aceitou os 20 eventos", enviados == 20 and not erros)

    ids = [e["event_id"] for e in lote]
    processados = apoio.esperar(
        lambda: sum(1 for i in ids if apoio.processado(i)) == len(ids),
        limite=a.prazo,
    )
    vistos = sum(1 for i in ids if apoio.processado(i))
    r.confere("a análise processou os 20 eventos (%d/20)" % vistos, processados)

    achados = {}
    for origem in origens:
        achados.update(
            {
                "%s/%s" % (origem, regra): item
                for regra, item in apoio.incidentes_da_origem(origem, minuto).items()
            }
        )
    r.confere(
        "nenhum incidente foi aberto (%d encontrados)" % len(achados), not achados
    )

    maior = max(apoio.contador(o, "alto_volume", minuto) for o in origens)
    r.confere(
        "nenhuma origem passou de 100 requisições (máximo %d)" % maior, maior < 100
    )
    return r


# --------------------------------------------------------------------- teste 2
def teste_2(a):
    r = Resultado(2, "Força bruta", "incidente Alto e um alerta")
    titulo("TESTE 2 · Força bruta — 10 logins errados seguidos")

    horario, minuto = apoio.minuto_seguro(folga=20)
    origem = apoio.ip_de_teste()
    lote = apoio.perfil_forca_bruta(origem, horario, 10)
    print("   origem: %s · minuto %s" % (origem, minuto))

    enviados, erros = apoio.enviar(lote, api=a.api, paralelo=a.paralelo)
    r.confere("a API aceitou os 10 logins errados", enviados == 10 and not erros)

    item = apoio.esperar(
        lambda: _alto(apoio.incidente(origem, "forca_bruta", minuto)),
        limite=a.prazo,
    )
    item = item or apoio.incidente(origem, "forca_bruta", minuto)

    r.confere("abriu incidente de força bruta", bool(item))
    if item:
        r.confere("nível alto (10 senhas erradas)", item.get("nivel") == "alto")
        r.confere("contagem igual a 10", int(item.get("total", 0)) == 10)
        r.confere("marcado como alertado", bool(item.get("alertado")))

    # A chave do incidente é origem#regra#minuto, sem o nível: as 10 senhas
    # erradas somam num único incidente, que subiu de baixo a médio e a alto.
    r.confere(
        "o contador do minuto registrou as 10 tentativas",
        apoio.contador(origem, "forca_bruta", minuto) == 10,
    )

    outros = apoio.incidentes_da_origem(origem, minuto)
    r.confere(
        "nenhuma outra regra disparou (10 < 100 requisições)",
        list(outros) == ["forca_bruta"],
    )

    alertas = apoio.alertas_de(origem)
    r.confere("exatamente um alerta chegou à fila-alertas (%d)" % len(alertas),
              len(alertas) == 1)
    if alertas:
        # O alerta sai na primeira vez que a origem entra em nível de alerta,
        # e não de novo quando o incidente sobe. Como as dez tentativas são
        # enviadas em paralelo, quem publica é a invocação que primeiro vir a
        # contagem em 5 ou mais — por isso o alerta pode dizer médio ou alto.
        # O que o slide exige é um alerta só, e o incidente terminando alto.
        r.confere(
            "o alerta saiu em nível de alerta (%s)" % alertas[0].get("nivel"),
            alertas[0].get("nivel") in ("medio", "alto"),
        )
    return r


def _alto(item):
    return item if item and item.get("nivel") == "alto" else None


# --------------------------------------------------------------------- teste 3
def teste_3(a):
    r = Resultado(3, "Alto volume", "incidente Alto")
    titulo("TESTE 3 · Alto volume — 200 requisições em 1 minuto")

    horario, minuto = apoio.minuto_seguro(folga=30)
    origem = apoio.ip_de_teste()
    lote = apoio.perfil_alto_volume(origem, horario, 200)
    por_pedido = 25 if a.rapido else 1
    print(
        "   origem: %s · minuto %s · %d evento(s) por requisição HTTP"
        % (origem, minuto, por_pedido)
    )

    comeco = time.time()
    enviados, erros = apoio.enviar(
        lote, api=a.api, lote_por_pedido=por_pedido, paralelo=a.paralelo
    )
    print("   envio em %.1f s" % (time.time() - comeco))
    r.confere("a API aceitou as 200 requisições", enviados == 200 and not erros)

    item = apoio.esperar(
        lambda: _alto(apoio.incidente(origem, "alto_volume", minuto)),
        limite=max(a.prazo, 240),
        intervalo=2,
    )
    item = item or apoio.incidente(origem, "alto_volume", minuto)

    r.confere("abriu incidente de alto volume", bool(item))
    if item:
        r.confere("nível alto (200 requisições)", item.get("nivel") == "alto")
        r.confere(
            "contagem chegou a 200 (contou %s)" % item.get("total"),
            int(item.get("total", 0)) >= 200,
        )
        r.confere("marcado como alertado", bool(item.get("alertado")))

    alertas = apoio.alertas_de(origem)
    r.confere(
        "um único alerta, mesmo tendo passado por médio e alto (%d)" % len(alertas),
        len(alertas) == 1,
    )
    return r


# --------------------------------------------------------------------- teste 4
def teste_4(a):
    r = Resultado(4, "Falha na análise", "vai para a fila de erros")
    titulo("TESTE 4 · Falha na análise — evento com defeito")

    horario, minuto = apoio.minuto_seguro(folga=5)
    origem = apoio.ip_de_teste()
    lote = apoio.perfil_defeito(origem, horario)
    event_id = lote[0]["event_id"]
    print("   origem: %s · event_id %s" % (origem, event_id))
    print("   tipo enviado: %r (o sistema não conhece)" % lote[0]["tipo"])

    enviados, erros = apoio.enviar(lote, api=a.api, paralelo=1)
    r.confere("a ingestão aceitou o evento (ela é permissiva)", enviados == 1)

    chave = apoio.esperar(lambda: apoio.no_s3(event_id), limite=30)
    r.confere("o evento bruto ficou guardado no S3 (%s)" % chave, bool(chave))

    print("   esperando as 3 tentativas e o envio à fila de erros…")
    comeco = time.time()
    achados = apoio.na_fila_de_erros(event_id, limite=max(a.prazo, 180))
    print("   %.0f s até a fila de erros" % (time.time() - comeco))

    r.confere("a mensagem chegou à fila de erros", bool(achados))
    r.confere(
        "nenhum incidente foi aberto a partir dela",
        not apoio.incidentes_da_origem(origem, minuto),
    )
    r.confere(
        "não ficou marcado como processado (senão não haveria 3 tentativas)",
        apoio.processado(event_id) is None,
    )
    return r


# --------------------------------------------------------------------- teste 5
def teste_5(a):
    r = Resultado(5, "Repetição", "um registro e um alerta")
    titulo("TESTE 5 · Repetição — o mesmo evento enviado 2 vezes")

    horario, minuto = apoio.minuto_seguro(folga=20)
    origem = "198.51.100.%d" % random.randint(10, 250)  # origem desconhecida
    lote = apoio.perfil_repetido(origem, horario)
    event_id = lote[0]["event_id"]
    print("   origem: %s · mesmo event_id duas vezes: %s" % (origem, event_id))

    enviados, erros = apoio.enviar(lote, api=a.api, paralelo=1)
    r.confere("a API aceitou as duas cópias", enviados == 2 and not erros)

    item = apoio.esperar(
        lambda: apoio.incidente(origem, "acesso_suspeito", minuto), limite=a.prazo
    )
    r.confere("abriu um incidente de acesso suspeito", bool(item))
    if item:
        r.confere(
            "contou o evento uma única vez (eventos=%s)" % item.get("eventos"),
            int(item.get("eventos", 0)) == 1,
        )
        r.confere("nível médio", item.get("nivel") == "medio")
        r.confere("marcado como alertado", bool(item.get("alertado")))

    r.confere(
        "o event_id está na tabela EventosProcessados",
        apoio.processado(event_id) is not None,
    )
    r.confere(
        "a repetição não virou um segundo registro",
        apoio.contador(origem, "alto_volume", minuto) == 1,
    )

    alertas = apoio.alertas_de(origem)
    r.confere("um único alerta (%d)" % len(alertas), len(alertas) == 1)
    return r


# --------------------------------------------------------------------- extra 6
def teste_6(a):
    r = Resultado(6, "Conta comprometida", "incidente Alto")
    titulo("TESTE 6 · Conta comprometida — login certo depois de 5 senhas erradas")

    horario, minuto = apoio.minuto_seguro(folga=20)
    origem = apoio.ip_de_teste()
    lote = apoio.perfil_conta_comprometida(origem, horario)
    print("   origem: %s · 6 senhas erradas e depois um login aceito" % origem)

    # Em sequência, e não em paralelo: o login aceito tem de chegar depois
    # das senhas erradas, senão a regra não teria o que encontrar.
    enviados, erros = apoio.enviar(lote[:6], api=a.api, paralelo=1)
    apoio.esperar(
        lambda: apoio.contador(origem, "forca_bruta", minuto) >= 6, limite=a.prazo
    )
    n2, e2 = apoio.enviar(lote[6:], api=a.api, paralelo=1)
    r.confere("a API aceitou os 7 eventos", enviados + n2 == 7 and not erros + e2)

    item = apoio.esperar(
        lambda: apoio.incidente(origem, "conta_comprometida", minuto), limite=a.prazo
    )
    r.confere("abriu incidente de conta comprometida", bool(item))
    if item:
        r.confere("nível alto (a regra é sempre alta)", item.get("nivel") == "alto")
        r.confere("marcado como alertado", bool(item.get("alertado")))

    forca = apoio.incidente(origem, "forca_bruta", minuto)
    r.confere(
        "também registrou a força bruta (6 senhas erradas = médio)",
        bool(forca) and forca.get("nivel") == "medio",
    )

    # Dois alertas porque são duas regras diferentes violadas pela mesma
    # origem no mesmo minuto: força bruta (médio) e conta comprometida (alto).
    alertas = apoio.alertas_de(origem)
    r.confere(
        "dois alertas: um por regra violada (%d)" % len(alertas), len(alertas) == 2
    )
    return r


TESTES = {1: teste_1, 2: teste_2, 3: teste_3, 4: teste_4, 5: teste_5, 6: teste_6}


def ambiente_de_pe(a):
    """Confere que o ambiente subiu antes de começar."""
    titulo("Conferindo o ambiente")
    try:
        import boto3  # noqa: F401
    except ImportError:
        print("   boto3 não está instalado: pip install -r tests/requirements.txt")
        return False

    try:
        filas = apoio.cliente("sqs").list_queues().get("QueueUrls", [])
        tabelas = apoio.cliente("dynamodb").list_tables()["TableNames"]
        funcoes = [
            f["FunctionName"]
            for f in apoio.cliente("lambda").list_functions()["Functions"]
        ]
    except Exception as erro:
        print("   o LocalStack não respondeu em %s: %s" % (apoio.ENDPOINT, erro))
        print("   suba o ambiente com: docker compose up -d")
        return False

    print("   filas:   %d" % len(filas))
    print("   tabelas: %s" % ", ".join(sorted(tabelas)))
    print("   funções: %s" % ", ".join(sorted(funcoes)))
    print("   API:     %s" % a.api)

    faltando = [
        f for f in ("ingestao", "analise", "notificador", "consulta")
        if f not in funcoes
    ]
    if faltando:
        print("   faltam funções: %s" % ", ".join(faltando))
        return False
    return True


def main(argv=None):
    p = argparse.ArgumentParser(description="Roda o plano de testes do slide 15.")
    p.add_argument("--api", default=apoio.API)
    p.add_argument(
        "--so",
        action="append",
        type=int,
        choices=sorted(TESTES),
        help="roda só este teste; pode repetir a opção",
    )
    p.add_argument(
        "--prazo",
        type=float,
        default=120.0,
        help="segundos de espera por resultado (padrão 120)",
    )
    p.add_argument("--paralelo", type=int, default=16)
    p.add_argument(
        "--rapido",
        action="store_true",
        help="no teste 3, agrupa 25 eventos por requisição HTTP",
    )
    a = p.parse_args(argv)

    print("=" * LARGURA)
    print("CyberSentinel · plano de testes (slide 15)")
    print("=" * LARGURA)

    if not ambiente_de_pe(a):
        return 2

    quais = sorted(set(a.so)) if a.so else sorted(TESTES)
    resultados = []
    for numero in quais:
        comeco = time.time()
        try:
            r = TESTES[numero](a)
        except Exception as erro:  # um teste que explode não derruba os outros
            r = Resultado(numero, "teste %d" % numero, "")
            r.falhas.append("o teste levantou %s: %s" % (type(erro).__name__, erro))
            print("   [FALHOU] %s" % r.falhas[-1])
        r.segundos = time.time() - comeco
        resultados.append(r)

    titulo("Resumo")
    print("%-4s %-22s %-32s %s" % ("#", "teste", "esperado", "resultado"))
    for r in resultados:
        print(
            "%-4s %-22s %-32s %s (%.0f s)"
            % (
                r.numero,
                r.nome[:22],
                r.esperado[:32],
                "passou" if r.passou else "FALHOU",
                r.segundos,
            )
        )
    for r in resultados:
        for falha in r.falhas:
            print("   teste %d: %s" % (r.numero, falha))

    passaram = sum(1 for r in resultados if r.passou)
    print("")
    print("%d de %d testes passaram." % (passaram, len(resultados)))
    return 0 if passaram == len(resultados) else 1


if __name__ == "__main__":
    sys.exit(main())
