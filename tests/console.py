# -*- coding: utf-8 -*-
"""Console do CyberSentinel.

Um prompt para conversar com o sistema: manda eventos pela API de verdade,
dispara os sete testes do plano e mostra os incidentes que a análise abriu,
conforme eles aparecem.

    python tests/console.py

Tudo o que ele envia sai por `POST /events`, como qualquer cliente faria, e
tudo o que ele mostra vem de `GET /incidents`. O console **não** escreve em
fila nem em tabela: se escrevesse, estaria fingindo o resultado em vez de
testar o sistema. É o mesmo caminho que o painel usa — só que aqui dá para
montar o evento na mão, campo por campo.

Também serve para um comando só, sem entrar no prompt:

    python tests/console.py 2
    python tests/console.py falha 5
    python tests/console.py incidentes 20
"""

import argparse
import json
import os
import random
import shlex
import sys
import time
import urllib.error
import urllib.request

import apoio

API = apoio.API
ESPERA = 30.0          # segundos olhando a análise depois de cada envio
INTERVALO = 2.0        # de quanto em quanto tempo o console pergunta à API

# Uma origem fixa é o que torna o console útil na mão: dois comandos
# seguidos somam no mesmo contador, e dá para ver o nível subir. É o mesmo
# IP que o painel usa (faixa 203.0.113.0/24, reservada a documentação).
ALVO = "203.0.113.7"

# Os sete testes do slide 15, na mesma ordem e com os mesmos números do
# painel — quem apertar `2` aqui dispara o que a tecla `2` dispara lá.
PLANO = (
    (1, "tráfego normal",     "normal",             "nenhum incidente"),
    (2, "força bruta",        "forca-bruta",        "alto · 1 alerta"),
    (3, "alto volume",        "alto-volume",        "alto"),
    (4, "falha na análise",   "defeito",            "vai para a fila de erros"),
    (5, "repetição",          "repetido",           "1 registro · 1 alerta"),
    (6, "conta comprometida", "conta-comprometida", "alto"),
    (7, "acesso suspeito",    "acesso-suspeito",    "médio"),
)

# Perfis em que a ordem dos eventos é a prova: o login aceito tem de chegar
# depois das senhas erradas. Mandados em paralelo, podem trocar de lugar.
EM_ORDEM = ("conta-comprometida", "repetido")

# Perfis em que a origem precisa ser desconhecida pelo sistema.
DESCONHECIDAS = ("acesso-suspeito", "repetido")

NOME_REGRA = {
    "forca_bruta": "força bruta",
    "alto_volume": "alto volume",
    "conta_comprometida": "conta comprometida",
    "acesso_suspeito": "acesso suspeito",
}

TIPOS = ("login_falho", "login_ok", "requisicao", "acesso_admin")


# ------------------------------------------------------------------------ cor
CORES = {
    "alto": "\033[91m", "medio": "\033[93m", "baixo": "\033[37m",
    "verde": "\033[92m", "ciano": "\033[96m", "fraco": "\033[90m",
    "forte": "\033[1m", "zero": "\033[0m",
}
USAR_COR = True


def c(texto, cor):
    if not USAR_COR or cor not in CORES:
        return texto
    return CORES[cor] + texto + CORES["zero"]


def preparar_terminal():
    """Liga as cores no Windows e garante que os acentos saiam certos."""
    if os.name == "nt":
        os.system("")  # acorda o suporte a ANSI no console do Windows
    for fluxo in (sys.stdout, sys.stderr):
        try:
            fluxo.reconfigure(encoding="utf-8")
        except (AttributeError, ValueError):
            pass


# -------------------------------------------------------------------- leitura
def buscar(caminho, tempo=15):
    pedido = urllib.request.Request(API + caminho, method="GET")
    with urllib.request.urlopen(pedido, timeout=tempo) as resposta:
        return json.loads(resposta.read().decode("utf-8"))


def incidentes(limite=200):
    return buscar("/incidents?limite=%d" % limite).get("incidentes", [])


def instantaneo():
    """Qual era o nível de cada incidente antes de eu mandar alguma coisa.

    Guardo o nível junto do id porque um incidente que sobe de baixo para
    alto é a coisa mais interessante que este sistema faz — e eu quero
    conseguir dizer "subiu", não só "apareceu".
    """
    try:
        return {i["incidente_id"]: i.get("nivel") for i in incidentes()}
    except (urllib.error.URLError, OSError, ValueError):
        return {}


def minuto_curto(m):
    texto = str(m or "")
    if "T" not in texto:
        return texto
    data, hora = texto.split("T", 1)
    partes = data.split("-")
    if len(partes) == 3:
        return "%s/%s %s" % (partes[2], partes[1], hora[:5])
    return texto


def corte(texto, largura):
    texto = str(texto or "")
    return texto if len(texto) <= largura else texto[: largura - 1] + "…"


ULTIMA_LISTA = []


def linha(i, marca=" "):
    nivel = i.get("nivel", "?")
    return "%s %s %-15s %-18s %-40s %4s  %s  %s" % (
        marca,
        c("%-5s" % nivel, nivel),
        i.get("origem", ""),
        corte(NOME_REGRA.get(i.get("regra"), i.get("regra")), 18),
        corte(i.get("motivo"), 40),
        i.get("total", ""),
        minuto_curto(i.get("minuto")),
        c("alerta", "verde") if i.get("alertado") else c("—", "fraco"),
    )


def cabecalho():
    return c(
        "   %-5s %-15s %-18s %-40s %4s  %-11s %s"
        % ("nível", "origem", "regra", "o que aconteceu", "n", "minuto", "alerta"),
        "fraco",
    )


# --------------------------------------------------------------------- espera
def acompanhar(antes, segundos, rotulo="a análise", graca=10.0):
    """Pergunta à API até aparecer coisa nova, imprimindo conforme chega.

    A análise é assíncrona: entre o `202` da API e a linha na tela há uma
    fila, uma Lambda e um banco. Este laço é a versão em terminal do que o
    painel faz sozinho a cada quatro segundos.

    Depois que alguma coisa aparece, fico só mais `graca` segundos — tempo
    de pegar uma escalada de nível logo atrás — e devolvo o prompt em vez de
    gastar o tempo todo. Com `graca=None` espero até o fim (é o caso do alto
    volume, em que o alto vem quase dois minutos depois do médio).
    """
    fim = time.time() + segundos
    visto = dict(antes)
    achou = 0
    desenhar = sys.stdout.isatty()
    print(cabecalho())
    try:
        while time.time() < fim:
            try:
                atuais = incidentes()
            except (urllib.error.URLError, OSError, ValueError) as erro:
                print(c("  a API não respondeu: %s" % erro, "alto"))
                return achou
            novos = []
            for i in reversed(atuais):  # do mais antigo para o mais novo
                ident = i["incidente_id"]
                if ident not in visto:
                    novos.append((i, "+"))
                elif visto[ident] != i.get("nivel"):
                    novos.append((i, "^"))
                visto[ident] = i.get("nivel")
            for i, marca in novos:
                if desenhar:
                    sys.stdout.write("\r\033[K")
                print(linha(i, c(" " + marca, "ciano")))
                achou += 1
            if novos and graca is not None:
                fim = min(fim, time.time() + graca)
            if desenhar:
                sys.stdout.write(
                    "\r\033[K"
                    + c("  esperando %s... %ds   (Ctrl+C volta ao prompt)"
                        % (rotulo, max(int(fim - time.time()), 0)), "fraco")
                )
                sys.stdout.flush()
            time.sleep(INTERVALO)
    except KeyboardInterrupt:
        pass
    if desenhar:
        sys.stdout.write("\r\033[K")
        sys.stdout.flush()
    if not achou:
        print(c("  nada novo nesse tempo.", "fraco"))
    return achou


# ---------------------------------------------------------------------- envio
def mandar(lote, paralelo=16, espera=None, nota=None, graca=10.0):
    """Manda o lote pela API e fica olhando o que a análise faz com ele."""
    antes = instantaneo()
    comeco = time.time()
    enviados, erros = apoio.enviar(
        lote, api=API, lote_por_pedido=1, paralelo=paralelo
    )
    gasto = time.time() - comeco

    horario = lote[0].get("horario") or apoio.agora_iso()
    print("  %s  %s · %d requisição(ões) HTTP · minuto %s · %.1f s" % (
        c("%d evento(s) aceito(s) pela API" % enviados, "verde"),
        c(lote[0].get("origem", "?"), "ciano"),
        len(lote), minuto_curto(apoio.minuto_de(horario)), gasto,
    ))
    if erros:
        print(c("  %d erro(s); o primeiro: %s" % (len(erros), erros[0]), "alto"))
    if nota:
        print(c("  esperado: %s" % nota, "fraco"))

    return acompanhar(antes, ESPERA if espera is None else espera, graca=graca)


# ------------------------------------------------------------------- comandos
def cmd_teste(numero):
    achado = [t for t in PLANO if t[0] == numero]
    if not achado:
        print(c("  não existe teste %s; veja `plano`." % numero, "alto"))
        return
    _, nome, perfil, esperado = achado[0]

    if perfil in DESCONHECIDAS:
        origem = "198.51.100.%d" % random.randint(10, 250)
    else:
        origem = ALVO

    # Os testes prendem o horário no evento para que o lote inteiro caia na
    # mesma janela de um minuto, mesmo que a análise termine depois da virada.
    horario, _ = apoio.minuto_seguro(folga=5)
    lote = apoio.PERFIS[perfil](origem, horario)

    print(c("teste %d · %s" % (numero, nome), "forte"))
    if perfil == "alto-volume":
        print(c("  são 200 requisições e a fila entrega uma por segundo:"
                " o incidente leva uns 3 minutos para fechar.", "medio"))

    # O alto volume é o único que precisa de paciência: o médio aparece lá
    # pelos cem eventos e o alto só uns cem segundos depois, então aqui eu
    # não encurto a espera quando a primeira linha chega.
    demorado = perfil == "alto-volume"
    mandar(
        lote,
        paralelo=1 if perfil in EM_ORDEM else 16,
        espera=280.0 if demorado else (45.0 if perfil == "defeito" else None),
        nota=esperado,
        graca=None if demorado else 10.0,
    )


def parece_ip(texto):
    partes = str(texto).split(".")
    return len(partes) == 4 and all(p.isdigit() and int(p) < 256 for p in partes)


def cmd_evento(args):
    if not args:
        print("  uso: evento TIPO [origem] [chave=valor ...]")
        print("  tipos: " + ", ".join(TIPOS))
        return
    tipo = args[0]
    origem = ALVO
    extra = {}
    for parte in args[1:]:
        if "=" in parte:
            chave, valor = parte.split("=", 1)
            extra[chave] = valor
        elif parece_ip(parte):
            origem = parte
        else:
            # Um argumento solto que não é um IP quase sempre é engano — um
            # `rota=/admin` que o shell desmontou, um campo sem o `=`. Melhor
            # recusar do que abrir um incidente de uma origem que não existe.
            print(c("  não entendi `%s`." % parte, "alto"))
            print(c("  um argumento solto tem de ser o IP de origem; os outros"
                    " campos vão como chave=valor, sem espaços.", "fraco"))
            return
    origem = extra.pop("origem", origem)
    if not parece_ip(origem):
        print(c("  `%s` não parece um IP de origem." % origem, "alto"))
        return

    evento = apoio.evento(tipo, origem, apoio.agora_iso(), **extra)
    antes = instantaneo()
    try:
        codigo, resposta = apoio.postar(evento, api=API)
    except (urllib.error.URLError, OSError) as erro:
        print(c("  a API não aceitou: %s" % erro, "alto"))
        return
    print("  %s  %s" % (
        c("HTTP %d" % codigo, "verde" if codigo in (200, 202) else "alto"),
        c(json.dumps(resposta, ensure_ascii=False), "fraco"),
    ))
    if codigo == 202:
        print(c("  202 Accepted: recebi e vou analisar. A análise ainda não"
                " aconteceu — por isso não é 200.", "fraco"))
    acompanhar(antes, ESPERA)


def cmd_rajada(tipo, quantidade, **extra):
    horario = apoio.agora_iso()
    lote = [apoio.evento(tipo, ALVO, horario, **extra) for _ in range(quantidade)]
    print(c("%d × %s de %s" % (quantidade, tipo, ALVO), "forte"))
    mandar(lote)


def cmd_incidentes(args):
    global ULTIMA_LISTA
    limite = 12
    if args and args[0].isdigit():
        limite = max(1, min(int(args[0]), 200))
    try:
        dados = buscar("/incidents?limite=%d" % limite)
    except (urllib.error.URLError, OSError, ValueError) as erro:
        print(c("  a API não respondeu: %s" % erro, "alto"))
        return
    itens = dados.get("incidentes", [])
    ULTIMA_LISTA = itens
    resumo = dados.get("resumo", {})
    print("%s  %s  %s   alertas %s" % (
        c("alto %s" % resumo.get("alto", 0), "alto"),
        c("médio %s" % resumo.get("medio", 0), "medio"),
        c("baixo %s" % resumo.get("baixo", 0), "baixo"),
        dados.get("alertados", 0),
    ))
    if not itens:
        print(c("  nenhum incidente — o sistema está quieto.", "fraco"))
        return
    print(cabecalho())
    for n, i in enumerate(itens, 1):
        print(linha(i, c("%2d" % n, "fraco")))


def cmd_ver(args):
    if not args or not args[0].isdigit():
        print("  uso: ver N  (o N da lista de `incidentes`)")
        return
    n = int(args[0])
    if not ULTIMA_LISTA:
        # Fora do prompt não houve um `incidentes` antes; busco agora para
        # que `console.py ver 1` funcione sozinho.
        try:
            ULTIMA_LISTA.extend(incidentes(50))
        except (urllib.error.URLError, OSError, ValueError) as erro:
            print(c("  a API não respondeu: %s" % erro, "alto"))
            return
    if n < 1 or n > len(ULTIMA_LISTA):
        print(c("  só existem %d linhas; rode `incidentes` para vê-las."
                % len(ULTIMA_LISTA), "alto"))
        return
    i = ULTIMA_LISTA[n - 1]
    print(c("incidente %s" % i.get("incidente_id"), "forte"))
    for chave in sorted(i):
        print("  %-16s %s" % (chave, i[chave]))
    if not i.get("alertado"):
        print(c("  sem alerta: risco baixo só fica registrado (slide 11).", "fraco"))


def cmd_acompanhar():
    print(c("acompanhando — Ctrl+C para voltar ao prompt", "forte"))
    acompanhar(instantaneo(), 3600.0, rotulo="eventos")


def cmd_filas():
    try:
        sqs = apoio.cliente("sqs")
    except ImportError:
        print(c("  precisa do boto3: pip install -r tests/requirements.txt", "alto"))
        return
    for nome in (apoio.FILA_EVENTOS, apoio.FILA_ALERTAS, apoio.FILA_ERROS):
        try:
            atributos = sqs.get_queue_attributes(
                QueueUrl=apoio.url_fila(nome),
                AttributeNames=[
                    "ApproximateNumberOfMessages",
                    "ApproximateNumberOfMessagesNotVisible",
                ],
            )["Attributes"]
        except Exception as erro:
            print("  %-14s %s" % (nome, c(str(erro)[:60], "alto")))
            continue
        paradas = int(atributos["ApproximateNumberOfMessages"])
        em_voo = int(atributos["ApproximateNumberOfMessagesNotVisible"])
        aviso = ""
        if nome == apoio.FILA_EVENTOS and paradas > 60:
            aviso = c("   <- entupida; rode `limpar` antes de demonstrar", "medio")
        if nome == apoio.FILA_ERROS and paradas:
            aviso = c("   <- evento que falhou três vezes", "medio")
        print("  %-14s %4d esperando · %d em análise%s"
              % (nome, paradas, em_voo, aviso))
    print(c("  a fila entrega uma mensagem por segundo, de propósito:"
            " um evento com defeito não arrasta os outros.", "fraco"))


def cmd_limpar():
    try:
        import limpar
    except ImportError as erro:
        print(c("  não consegui carregar o limpar.py: %s" % erro, "alto"))
        return
    print(c("esvaziando filas e tabelas...", "forte"))
    limpar.limpar()


def cmd_status():
    print(c("API  %s" % API, "fraco"))
    comeco = time.time()
    try:
        dados = buscar("/incidents?limite=1")
    except (urllib.error.URLError, OSError, ValueError) as erro:
        print(c("  a API não respondeu: %s" % erro, "alto"))
        print(c("  o LocalStack subiu? `docker compose ps`", "fraco"))
        return
    print("  %s  %.0f ms · %s incidente(s) na última página" % (
        c("no ar", "verde"), (time.time() - comeco) * 1000,
        dados.get("total", "?"),
    ))
    cmd_filas()


def cmd_alvo(args):
    global ALVO
    if not args:
        print("  alvo atual: %s" % c(ALVO, "ciano"))
        return
    if args[0] != "novo" and not parece_ip(args[0]):
        print(c("  `%s` não parece um IP; use `alvo 203.0.113.9` ou `alvo novo`."
                % args[0], "alto"))
        return
    ALVO = apoio.ip_de_teste() if args[0] == "novo" else args[0]
    print("  alvo agora é %s" % c(ALVO, "ciano"))
    print(c("  comandos seguidos no mesmo minuto somam no mesmo contador.", "fraco"))


def cmd_plano():
    print(c("plano de testes · slide 15", "forte"))
    for numero, nome, perfil, esperado in PLANO:
        print("  %s  %-20s %-20s %s" % (
            c(str(numero), "ciano"), nome, c(perfil, "fraco"), c(esperado, "fraco")
        ))


AJUDA = """
  1 ... 7            os sete testes do plano        (`plano` mostra a lista)
  falha [n]          n senhas erradas no alvo                    (padrão 1)
  ok [n]             n logins aceitos no alvo
  req [n]            n requisições do alvo
  admin              um acesso a /admin a partir do alvo
  evento TIPO [origem] [chave=valor ...]    um evento montado na mão

  alvo [IP|novo]     mostra ou troca a origem dos comandos acima
  incidentes [n]     os últimos n incidentes                    (padrão 12)
  ver N              abre o incidente da linha N
  acompanhar         fica mostrando o que chega, até Ctrl+C
  filas              quantas mensagens há em cada fila
  limpar             esvazia filas e tabelas, sem derrubar o ambiente
  status             confere a API e o LocalStack
  plano              o plano de testes
  ajuda              esta lista
  sair
"""


def executar(texto):
    # O ﻿ aparece quando os comandos chegam por um cano em vez de
    # serem digitados; sem isto, o primeiro comando nunca é reconhecido.
    texto = texto.replace("﻿", "").strip()
    try:
        partes = shlex.split(texto)
    except ValueError:
        partes = texto.split()
    if not partes:
        return True
    cmd, args = partes[0].lower(), partes[1:]
    n = int(args[0]) if args and args[0].isdigit() else 1

    if cmd in ("sair", "q", "exit", "quit"):
        return False
    elif cmd.isdigit() and 1 <= int(cmd) <= 9:
        cmd_teste(int(cmd))
    elif cmd in ("ajuda", "?", "help", "h"):
        print(AJUDA)
    elif cmd == "falha":
        cmd_rajada("login_falho", n, usuario="admin")
    elif cmd == "ok":
        cmd_rajada("login_ok", n, usuario="admin")
    elif cmd == "req":
        cmd_rajada("requisicao", n, rota="/api/dados")
    elif cmd == "admin":
        cmd_rajada("acesso_admin", n, rota="/admin", usuario="admin")
    elif cmd == "evento":
        cmd_evento(args)
    elif cmd in ("incidentes", "inc", "i"):
        cmd_incidentes(args)
    elif cmd == "ver":
        cmd_ver(args)
    elif cmd in ("acompanhar", "seguir"):
        cmd_acompanhar()
    elif cmd == "filas":
        cmd_filas()
    elif cmd == "limpar":
        cmd_limpar()
    elif cmd == "status":
        cmd_status()
    elif cmd == "alvo":
        cmd_alvo(args)
    elif cmd == "plano":
        cmd_plano()
    else:
        print(c("  não conheço `%s`. `ajuda` lista o que dá para fazer." % cmd, "alto"))
    return True


def prompt():
    print(c("CyberSentinel", "forte") + c(" · console", "ciano"))
    print(c("  %s" % API, "fraco"))
    print(c("  `ajuda` lista os comandos · `1` a `7` disparam os testes do plano",
            "fraco"))
    print()
    while True:
        try:
            texto = input(c("cyber> ", "ciano"))
        except (EOFError, KeyboardInterrupt):
            print()
            return 0
        try:
            if not executar(texto):
                return 0
        except KeyboardInterrupt:
            print(c("\n  interrompido.", "fraco"))
        except Exception as erro:  # o prompt não pode morrer por um comando
            print(c("  deu errado: %s" % erro, "alto"))


def main(argv=None):
    global API, ESPERA, USAR_COR, ALVO

    p = argparse.ArgumentParser(
        description="Console interativo do CyberSentinel.",
        epilog="Sem argumentos, abre o prompt. Com argumentos, roda um comando e sai.",
    )
    p.add_argument("--api", default=apoio.API, help="endereço base da API")
    p.add_argument("--alvo", default=ALVO, help="origem padrão dos eventos")
    p.add_argument("--espera", type=float, default=ESPERA,
                   help="segundos olhando a análise depois de cada envio")
    p.add_argument("--sem-cor", action="store_true", help="saída sem cores")
    p.add_argument("comando", nargs="*", help="um comando para rodar e sair")
    a = p.parse_args(argv)

    API, ESPERA, ALVO = a.api, a.espera, a.alvo
    USAR_COR = not a.sem_cor
    preparar_terminal()

    if a.comando:
        executar(" ".join(a.comando))
        return 0
    return prompt()


if __name__ == "__main__":
    sys.exit(main())
