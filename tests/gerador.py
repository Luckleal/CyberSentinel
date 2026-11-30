# -*- coding: utf-8 -*-
"""Gerador de tráfego do CyberSentinel.

"Um gerador cria acessos normais e ataques falsos" (slide 02). É isto.

Exemplos:

    python tests/gerador.py --perfil normal
    python tests/gerador.py --perfil forca-bruta
    python tests/gerador.py --perfil alto-volume --paralelo 24
    python tests/gerador.py --perfil forca-bruta --origem 203.0.113.7
    python tests/gerador.py --perfil ruido --repetir 10 --intervalo 3

Os eventos vão pela API de verdade (POST /events), como um cliente qualquer.
O gerador não escreve em fila nem em tabela: se escrevesse, não estaria
testando o sistema, estaria fingindo o resultado.
"""

import argparse
import random
import sys
import time

import apoio


def perfil_ruido(origem, horario):
    """Tráfego de fundo: acessos comuns de origens conhecidas, sem ataque."""
    lote = []
    for _ in range(random.randint(3, 9)):
        lote.append(
            apoio.evento(
                random.choice(["requisicao", "requisicao", "login_ok", "login_falho"]),
                random.choice(apoio.CONHECIDAS),
                horario,
                rota=random.choice(["/relatorios", "/api/dados", "/perfil"]),
            )
        )
    return lote


MONTAR = dict(apoio.PERFIS)
MONTAR["ruido"] = perfil_ruido

# Perfis em que a origem é, de propósito, desconhecida pelo sistema.
DESCONHECIDAS = ("acesso-suspeito", "repetido")


def main(argv=None):
    p = argparse.ArgumentParser(
        description="Gera tráfego normal e ataques falsos contra o CyberSentinel."
    )
    p.add_argument(
        "--perfil",
        required=True,
        choices=sorted(MONTAR),
        help="que tipo de tráfego enviar",
    )
    p.add_argument("--api", default=apoio.API, help="endereço base da API")
    p.add_argument(
        "--origem",
        help="IP de origem; o padrão é um IP novo da faixa 203.0.113.0/24",
    )
    p.add_argument(
        "--quantidade",
        type=int,
        help="quantos eventos (vale para forca-bruta e alto-volume)",
    )
    p.add_argument(
        "--lote",
        type=int,
        default=1,
        help="eventos por requisição HTTP; 1 (padrão) é uma requisição por evento",
    )
    p.add_argument("--paralelo", type=int, default=16, help="requisições simultâneas")
    p.add_argument("--repetir", type=int, default=1, help="quantas rodadas")
    p.add_argument(
        "--intervalo", type=float, default=2.0, help="segundos entre rodadas"
    )
    a = p.parse_args(argv)

    for rodada in range(1, a.repetir + 1):
        horario, minuto = apoio.minuto_seguro(folga=5)

        if a.origem:
            origem = a.origem
        elif a.perfil in DESCONHECIDAS:
            origem = "198.51.100.%d" % random.randint(10, 250)
        else:
            origem = apoio.ip_de_teste()

        montar = MONTAR[a.perfil]
        if a.quantidade and a.perfil in ("forca-bruta", "alto-volume"):
            lote = montar(origem, horario, a.quantidade)
        else:
            lote = montar(origem, horario)

        comeco = time.time()
        enviados, erros = enviar_lote(lote, a)
        gasto = time.time() - comeco

        print(
            "[%d/%d] perfil=%s origem=%s minuto=%s enviados=%d/%d em %.1f s"
            % (
                rodada,
                a.repetir,
                a.perfil,
                origem,
                minuto,
                enviados,
                len(lote),
                gasto,
            )
        )
        if erros:
            print("   %d erro(s); o primeiro: %s" % (len(erros), erros[0]))

        if rodada < a.repetir:
            time.sleep(a.intervalo)

    return 0


def enviar_lote(lote, a):
    return apoio.enviar(
        lote, api=a.api, lote_por_pedido=max(1, a.lote), paralelo=max(1, a.paralelo)
    )


if __name__ == "__main__":
    sys.exit(main())
