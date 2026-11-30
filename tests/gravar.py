# -*- coding: utf-8 -*-
"""Grava o painel em funcionamento e monta um GIF.

Abre o painel num navegador sem janela, dispara os perfis de tráfego em
horários combinados e fotografa a mesma aba uma vez por segundo. A aba fica
viva o filme inteiro: quem atualiza a tabela é o próprio painel, relendo a
API de quatro em quatro segundos. Nada é encenado — é o sistema rodando.

Exemplos:

    python tests/gravar.py
    python tests/gravar.py --saida docs/painel.gif --fps 3
    python tests/gravar.py --roteiro 1:forca-bruta,8:acesso-suspeito --duracao 40

Precisa de três coisas além do ambiente no ar:

* Microsoft Edge ou Google Chrome (é de onde saem as fotos);
* `ffmpeg` no PATH (é quem monta o GIF);
* `websocket-client`, que vem em `tests/requirements.txt`.
"""

import argparse
import base64
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request

import apoio
import limpar as limpeza

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAINEL = os.environ.get("PAINEL", "http://localhost:8080")

# Segundo (contado do início da gravação) em que cada perfil é disparado.
#
# O alto volume fica de fora de propósito: são 200 eventos, e a fila entrega
# um por segundo, porque a ligação com a análise usa batchSize=1 — assim um
# evento com defeito não arrasta os outros da mesma leva para a fila de erros.
# Filmá-lo daria mais de três minutos, e ainda seguraria todo o resto atrás
# dele na fila. Para vê-lo, use o gerador e espere: é o teste 3.
ROTEIRO = "1:acesso-suspeito,3:forca-bruta,9:conta-comprometida,20:normal"

# Perfis cuja origem precisa ser desconhecida pelo sistema, como no gerador.
DESCONHECIDAS = ("acesso-suspeito", "repetido")

# A conta comprometida depende da ordem: as senhas erradas têm de ser contadas
# antes do login aceito, senão a regra não dispara.
EM_ORDEM = ("conta-comprometida", "repetido")


# ------------------------------------------------------------------ navegador
def achar_navegador(indicado=None):
    if indicado:
        return indicado
    candidatos = [
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    ]
    for nome in ("msedge", "google-chrome", "chromium", "chrome"):
        achado = shutil.which(nome)
        if achado:
            candidatos.insert(0, achado)
    for caminho in candidatos:
        if os.path.isfile(caminho):
            return caminho
    raise SystemExit(
        "não achei o Edge nem o Chrome; passe o caminho em --navegador"
    )


def abrir_navegador(caminho, porta, pasta):
    """Sobe o navegador sem janela, com o protocolo do DevTools ligado.

    O processo que a gente inicia sai quase na hora: quem fica de pé é o
    navegador que ele deixa para trás. Por isso o desligamento no fim é pelo
    próprio protocolo (Browser.close), e não por este objeto.
    """
    subprocess.Popen(
        [
            caminho,
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-extensions",
            "--remote-debugging-port=%d" % porta,
            "--remote-allow-origins=*",
            "--user-data-dir=" + pasta,
            "about:blank",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    fim = time.time() + 30
    while time.time() < fim:
        try:
            with urllib.request.urlopen(
                "http://localhost:%d/json/version" % porta, timeout=2
            ) as resposta:
                return json.loads(resposta.read().decode("utf-8"))
        except (urllib.error.URLError, OSError):
            time.sleep(0.5)
    raise SystemExit("o navegador não respondeu na porta %d" % porta)


class Ligacao(object):
    """Uma conversa com o navegador pelo protocolo do DevTools."""

    def __init__(self, endereco):
        import websocket

        # Sem o cabeçalho Origin: o navegador recusa conexões vindas de uma
        # origem que não esteja na lista do --remote-allow-origins.
        self.ws = websocket.create_connection(
            endereco, timeout=30, suppress_origin=True
        )
        self.n = 0

    def chama(self, metodo, **parametros):
        self.n += 1
        self.ws.send(json.dumps({"id": self.n, "method": metodo, "params": parametros}))
        while True:
            resposta = json.loads(self.ws.recv())
            if resposta.get("id") == self.n:
                if "error" in resposta:
                    raise RuntimeError("%s: %s" % (metodo, resposta["error"]))
                return resposta.get("result", {})

    def fecha(self):
        try:
            self.ws.close()
        except Exception:
            pass


def abrir_aba(porta, url, largura, altura):
    pedido = urllib.request.Request(
        "http://localhost:%d/json/new?%s" % (porta, url), method="PUT"
    )
    with urllib.request.urlopen(pedido, timeout=10) as resposta:
        destino = json.loads(resposta.read().decode("utf-8"))
    aba = Ligacao(destino["webSocketDebuggerUrl"])
    aba.chama(
        "Emulation.setDeviceMetricsOverride",
        width=largura, height=altura, deviceScaleFactor=1, mobile=False,
    )
    return aba


def foto(aba, destino):
    dados = aba.chama("Page.captureScreenshot", format="png")["data"]
    with open(destino, "wb") as saida:
        saida.write(base64.b64decode(dados))


# ---------------------------------------------------------------------- envio
def manda(perfil, horario):
    """Dispara um perfil numa linha de execução à parte, para não travar a
    captura enquanto as requisições vão e voltam."""

    def tarefa():
        try:
            import random

            if perfil in DESCONHECIDAS:
                origem = "198.51.100.%d" % random.randint(10, 250)
            else:
                origem = apoio.ip_de_teste()
            lote = apoio.PERFIS[perfil](origem, horario)
            apoio.enviar(lote, paralelo=1 if perfil in EM_ORDEM else 24)
            print("   %-22s %3d eventos  %s" % (perfil, len(lote), origem))
        except Exception as erro:
            print("   %-22s falhou: %s" % (perfil, erro))

    linha = threading.Thread(target=tarefa, daemon=True)
    linha.start()
    return linha


def ler_roteiro(texto):
    roteiro = {}
    for pedaco in texto.split(","):
        pedaco = pedaco.strip()
        if not pedaco:
            continue
        segundo, _, perfil = pedaco.partition(":")
        perfil = perfil.strip()
        if perfil not in apoio.PERFIS:
            raise SystemExit(
                "perfil desconhecido: %s (há %s)"
                % (perfil, ", ".join(sorted(apoio.PERFIS)))
            )
        roteiro[int(segundo)] = perfil
    if not roteiro:
        raise SystemExit("o roteiro está vazio")
    return roteiro


# ------------------------------------------------------------------- gravação
def montar_gif(quadros, saida, fps, largura, parada):
    """Junta os quadros num GIF, com paleta própria.

    A paleta é calculada a partir dos próprios quadros (`palettegen`): com as
    256 cores padrão do GIF, o fundo quase preto do painel vira faixas. O
    `diff_mode` guarda só o retângulo que mudou de um quadro para o outro —
    é o que deixa o arquivo em pouco mais de cem quilobytes.
    """
    filtro = (
        "tpad=stop_mode=clone:stop_duration=%g,"
        "scale=%d:-1:flags=lanczos,"
        "split[a][b];[a]palettegen=max_colors=80:stats_mode=diff[p];"
        "[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle"
    ) % (parada, largura)

    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error",
            "-framerate", str(fps),
            "-i", os.path.join(quadros, "q%04d.png"),
            "-vf", filtro,
            "-loop", "0",
            saida,
        ],
        check=True,
    )


def main(argv=None):
    p = argparse.ArgumentParser(
        description="Grava o painel em funcionamento e monta um GIF."
    )
    p.add_argument(
        "--saida",
        default=os.path.join(RAIZ, "docs", "painel.gif"),
        help="arquivo do GIF (padrão: docs/painel.gif)",
    )
    p.add_argument("--painel", default=PAINEL, help="endereço do painel")
    p.add_argument("--roteiro", default=ROTEIRO, help="segundo:perfil, separados por vírgula")
    p.add_argument("--duracao", type=float, default=56.0, help="segundos de gravação")
    p.add_argument("--cadencia", type=float, default=1.0, help="segundos entre fotos")
    p.add_argument("--fps", type=float, default=3.0, help="quadros por segundo no GIF")
    p.add_argument("--largura", type=int, default=1280, help="largura da janela")
    p.add_argument("--altura", type=int, default=740, help="altura da janela")
    p.add_argument("--largura-gif", type=int, default=1000, help="largura do GIF")
    p.add_argument("--parada", type=float, default=1.6, help="segundos parado no fim")
    p.add_argument("--porta", type=int, default=9333, help="porta do DevTools")
    p.add_argument("--navegador", help="caminho do Edge ou do Chrome")
    p.add_argument("--sem-limpar", action="store_true", help="não limpar antes")
    p.add_argument("--guardar-quadros", help="pasta onde deixar os PNG")
    a = p.parse_args(argv)

    if not shutil.which("ffmpeg"):
        raise SystemExit("o ffmpeg não está no PATH; sem ele não dá para montar o GIF")
    try:
        import websocket  # noqa: F401
    except ImportError:
        raise SystemExit(
            "falta o websocket-client: pip install -r tests/requirements.txt"
        )

    roteiro = ler_roteiro(a.roteiro)
    navegador = achar_navegador(a.navegador)

    # Um evento de aquecimento antes de tudo: na primeira invocação a análise
    # ainda sobe o contêiner dela, e isso comeria os primeiros quinze segundos
    # do filme. O que ele gravar será apagado na limpeza, logo abaixo.
    if not a.sem_limpar:
        print("aquecendo a análise...")
        horario, _ = apoio.minuto_seguro(folga=5)
        manda("acesso-suspeito", horario).join(timeout=20)
        time.sleep(12)

        print("limpando o quadro...")
        limpeza.limpar()

    quadros = a.guardar_quadros or tempfile.mkdtemp(prefix="cybersentinel-")
    if not os.path.isdir(quadros):
        os.makedirs(quadros)

    print("abrindo o painel em %s..." % os.path.basename(navegador))
    perfil_navegador = tempfile.mkdtemp(prefix="cybersentinel-navegador-")
    abrir_navegador(navegador, a.porta, perfil_navegador)
    # ?auto=0: o painel abre parado, para a gravação ter só o roteiro abaixo.
    separador = "&" if "?" in a.painel else "?"
    aba = abrir_aba(a.porta, a.painel + separador + "auto=0", a.largura, a.altura)
    time.sleep(4)  # deixa a primeira leitura da API terminar

    # Um só horário para a gravação inteira: assim os perfis caem todos na
    # mesma janela de um minuto e nenhum envio para à espera da virada.
    horario, minuto = apoio.minuto_seguro(folga=5)
    print("gravando %gs (minuto %s)..." % (a.duracao, minuto))

    disparados = set()
    numero = 0
    comeco = time.time()
    try:
        while True:
            agora = time.time() - comeco
            for segundo, perfil in sorted(roteiro.items()):
                if agora >= segundo and segundo not in disparados:
                    disparados.add(segundo)
                    manda(perfil, horario)
            if agora > a.duracao:
                break
            foto(aba, os.path.join(quadros, "q%04d.png" % numero))
            numero += 1
            atraso = comeco + numero * a.cadencia - time.time()
            if atraso > 0:
                time.sleep(atraso)
    finally:
        aba.fecha()
        try:
            with urllib.request.urlopen(
                "http://localhost:%d/json/version" % a.porta, timeout=5
            ) as resposta:
                navegador_ws = json.loads(resposta.read().decode("utf-8"))
            browser = Ligacao(navegador_ws["webSocketDebuggerUrl"])
            browser.chama("Browser.close")
            browser.fecha()
        except Exception:
            pass

    print("%d quadros; montando o GIF..." % numero)
    pasta_saida = os.path.dirname(os.path.abspath(a.saida))
    if pasta_saida and not os.path.isdir(pasta_saida):
        os.makedirs(pasta_saida)
    montar_gif(quadros, a.saida, a.fps, a.largura_gif, a.parada)

    tamanho = os.path.getsize(a.saida) / 1024.0
    print(
        "%s — %d quadros, %.0f KB, %.0fs de reprodução"
        % (a.saida, numero, tamanho, numero / a.fps + a.parada)
    )

    if not a.guardar_quadros:
        shutil.rmtree(quadros, ignore_errors=True)
    shutil.rmtree(perfil_navegador, ignore_errors=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
