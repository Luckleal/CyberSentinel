# Como rodar o CyberSentinel no seu notebook

Passo a passo, do zero até os testes passando. Escrito para Windows com
PowerShell, que é onde o projeto foi desenvolvido; no Linux e no macOS muda só
o caminho do Python (`.venv/bin/python` em vez de `.\.venv\Scripts\python.exe`).

Índice:

1. [O que precisa estar instalado](#1-o-que-precisa-estar-instalado)
2. [Subir o ambiente](#2-subir-o-ambiente)
3. [Conferir que subiu](#3-conferir-que-subiu)
4. [Preparar o Python dos testes](#4-preparar-o-python-dos-testes)
5. [Como uma requisição é feita](#5-como-uma-requisição-é-feita)
6. [Mandar eventos: os três caminhos](#6-mandar-eventos-os-três-caminhos)
7. [Ler o resultado](#7-ler-o-resultado)
8. [O plano de testes automatizado](#8-o-plano-de-testes-automatizado)
9. [Limpar o quadro e gravar o painel](#9-limpar-o-quadro-e-gravar-o-painel)
10. [Mexer no código](#10-mexer-no-código)
11. [Quando der errado](#11-quando-der-errado)

---

## 1. O que precisa estar instalado

| | Para quê | Como conferir |
|---|---|---|
| **Docker Desktop** | roda o LocalStack e o painel | `docker --version` |
| **Python 3.10+** | só os testes; o sistema roda dentro do LocalStack | `python --version` |
| ffmpeg *(opcional)* | só para `tests/gravar.py` | `ffmpeg -version` |
| Edge ou Chrome *(opcional)* | idem | já vem no Windows |

O Docker Desktop precisa estar **aberto e rodando** — não basta estar
instalado. Se o ícone da baleia não estiver na bandeja do sistema, abra o
Docker Desktop e espere ele dizer *Engine running*.

Não é preciso ter conta na AWS, nem chave, nem cartão. O LocalStack emula os
serviços na sua máquina, e as credenciais do projeto são literalmente
`test`/`test` (está no `.env`).

---

## 2. Subir o ambiente

> **Todo comando deste guia roda de dentro da pasta do projeto.** O
> `docker compose` procura o `docker-compose.yml` na pasta em que você está;
> se você estiver em `C:\Windows\system32`, ele responde
> `no configuration file provided: not found`. Não é erro de instalação —
> é pasta errada.

Abra o PowerShell e entre na pasta do projeto:

```powershell
cd "C:\Users\luckl\OneDrive\Documentos\CyberSentinel"
```

Confira que chegou — isto tem de listar o arquivo:

```powershell
ls docker-compose.yml
```

E suba os dois contêineres:

```powershell
docker compose up -d
```

Na primeira vez isso baixa as imagens (`localstack/localstack:3` e
`nginx:alpine`) — uns 700 MB, alguns minutos. Nas vezes seguintes leva
segundos.

Acompanhe a criação dos recursos:

```powershell
docker compose logs -f localstack
```

Você vai ver os sete passos da pasta `init/ready.d/` rodando em ordem: bucket,
filas, tópico, tabelas, funções, rotas. Quando aparecer

```
CyberSentinel pronto.
```

está no ar. Saia do acompanhamento com `Ctrl+C` — isso **não** derruba nada,
só para de mostrar os registros.

### O que subiu

| | Onde |
|---|---|
| Painel | <http://localhost:8080> |
| API | `http://localhost:4566/restapis/cyber01/prod/_user_request_` |
| LocalStack | `http://localhost:4566` |

Na API há quatro rotas. Duas são o detector — `POST /events`, por onde os
eventos entram, e `GET /incidents`, que o painel lê. As outras duas,
`POST /register` e `POST /login`, são da **aplicação vigiada**: a tela de login
que o painel mostra no teste **Login real**. Ela não é o CyberSentinel; é um
cliente dele, como qualquer outro sistema que quisesse ser vigiado.

Vale entender uma escolha aqui: **não existe volume de dados**. No LocalStack
gratuito os dados somem quando o contêiner reinicia, e é a pasta
`init/ready.d/` que recria fila, tabelas, funções e rotas a cada `up`. Isso é
proposital — o ambiente inteiro é descrito por código, e qualquer pessoa do
grupo sobe um ambiente idêntico com um comando só.

---

## 3. Conferir que subiu

Abra <http://localhost:8080>. Se o painel aparecer com a luz verde no canto
direito, a API está respondendo.

Pela linha de comando:

```powershell
curl "http://localhost:4566/restapis/cyber01/prod/_user_request_/incidents?limite=5"
```

Resposta esperada, com a tabela ainda vazia:

```json
{"incidentes": [], "total": 0, "resumo": {"alto": 0, "medio": 0, "baixo": 0}, "alertados": 0, "consultado_em": "..."}
```

---

## 4. Preparar o Python dos testes

Este ambiente Python é **só para os testes**. O sistema em si (as quatro
Lambdas) roda dentro do LocalStack, em contêineres próprios — o Python do seu
notebook não executa nenhuma parte dele.

Criar o ambiente, uma vez só:

```powershell
python -m venv .venv
```

```powershell
.\.venv\Scripts\python.exe -m pip install -r tests\requirements.txt
```

São duas bibliotecas: `boto3`, que é o SDK da AWS e serve para os testes
conferirem o resultado nas tabelas, nas filas e no bucket; e
`websocket-client`, que só o `tests/gravar.py` usa.

Repare no que **não** está ali: nada para mandar as requisições. O envio usa a
biblioteca padrão do Python (`urllib`), de propósito — mandar um evento tem de
ser tão simples quanto qualquer cliente HTTP faria.

---

## 5. Como uma requisição é feita

Esta é a parte que mais vale entender, porque é o coração da demonstração.

### O formato

Um evento é um JSON com **dois campos obrigatórios**:

```json
{
  "tipo": "login_falho",
  "origem": "203.0.113.7"
}
```

| Campo | Obrigatório | O que é |
|---|---|---|
| `tipo` | sim | `login_falho`, `login_ok`, `requisicao` ou `acesso_admin` |
| `origem` | sim* | o IP de quem gerou o evento |
| `usuario` | não | a conta envolvida |
| `rota` | não | o caminho acessado, p. ex. `/admin/usuarios` |
| `event_id` | não | um UUID; se faltar, a ingestão gera |
| `horario` | não | ISO 8601; se faltar, a ingestão usa o relógio dela |

\* Se `origem` faltar, a ingestão usa o IP de quem fez a requisição.

### O caminho que ele percorre

```
você  ──POST /events──▶  API Gateway  ──▶  Lambda ingestão
                                              │
                               guarda o bruto │ no S3
                                              ▼
                                         SQS fila-eventos
                                              │
                                              ▼
                                        Lambda análise
                                        conta, decide o risco
                                              │
                        ┌─────────────────────┼─────────────────┐
                        ▼                     ▼                 ▼
                   DynamoDB             SNS tópico         (se falhar 3x)
                   Incidentes           de alertas          SQS fila-erros
                        │                     │
                        │            ┌────────┴────────┐
                        │            ▼                 ▼
                        │     SQS fila-alertas   Lambda notificador
                        │                         grava relatório no S3
                        ▼
                  GET /incidents ──▶ o painel
```

### Por que a resposta é 202, e não 200

A ingestão guarda no S3, põe na fila e responde **na hora**, sem esperar a
análise:

```json
{"recebidos": 1, "eventos": [{"event_id": "...", "s3": "eventos/2026/11/29/18/....json"}]}
```

`202 Accepted` significa *recebi e vou analisar*. Se fosse `200`, estaria
dizendo que o trabalho terminou — e não terminou. É consistência eventual: o
incidente aparece alguns segundos depois. Esse desacoplamento é o que permite
receber uma rajada de 200 eventos sem derrubar nada.

### Uma particularidade que vale saber

A fila entrega **uma mensagem por segundo** para a análise, porque a ligação
usa `batchSize=1`. É de propósito: assim um evento com defeito não arrasta os
outros da mesma leva para a fila de erros (é exatamente o que o teste 4
exige). O preço é que 200 eventos levam uns três minutos para serem
analisados. Não é lentidão do sistema — é isolamento por evento.

---

## 6. Mandar eventos: os cinco caminhos

Os cinco passam pela **mesma API**. Nenhum escreve direto na fila ou na
tabela — se escrevesse, não estaria testando o sistema, estaria fingindo o
resultado.

### a) Na mão, com curl

Um login errado:

```powershell
curl -X POST "http://localhost:4566/restapis/cyber01/prod/_user_request_/events" -H "content-type: application/json" -d "{\"tipo\":\"login_falho\",\"origem\":\"203.0.113.7\",\"usuario\":\"admin\"}"
```

Se preferir PowerShell puro, que não exige escapar as aspas:

```powershell
Invoke-RestMethod -Method Post -Uri "http://localhost:4566/restapis/cyber01/prod/_user_request_/events" -ContentType "application/json" -Body '{"tipo":"login_falho","origem":"203.0.113.7","usuario":"admin"}'
```

Mande esse mesmo comando **dez vezes dentro do mesmo minuto** e você terá um
incidente de força bruta em nível alto.

Dá para mandar uma lista também, até 500 por requisição:

```powershell
Invoke-RestMethod -Method Post -Uri "http://localhost:4566/restapis/cyber01/prod/_user_request_/events" -ContentType "application/json" -Body '[{"tipo":"login_falho","origem":"203.0.113.8"},{"tipo":"login_falho","origem":"203.0.113.8"}]'
```

### b) Pelo painel

<http://localhost:8080> abre no modo **automático**: os oito testes rodam em
sequência, sozinhos, e o mapa mostra o caminho de cada evento. Barra de espaço
pausa, seta para a direita pula e as teclas `1` a `8` saltam para um teste.

A tecla `M` passa para o modo **manual** (nada roda sem você pedir), `P` liga o
**passo a passo** (avança com a barra de espaço), `A` volta ao automático e `L`
liga a câmera lenta. Para abrir já parado, use
<http://localhost:8080/?auto=0>.

O painel monta os eventos no navegador e manda pela API, igual ao curl. Veja
em `painel/js/cenarios.js` se quiser conferir. Para animar o mapa ele ainda lê
os registros das Lambdas, as filas, o S3 e as tabelas, pelo endereço `/aws/`
do próprio painel (veja `painel-nginx/default.conf`).

### c) Pelo gerador de tráfego

```powershell
.\.venv\Scripts\python.exe tests\gerador.py --perfil forca-bruta
```

```powershell
.\.venv\Scripts\python.exe tests\gerador.py --perfil alto-volume --paralelo 24
```

Tráfego de fundo contínuo, para deixar rodando durante a apresentação:

```powershell
.\.venv\Scripts\python.exe tests\gerador.py --perfil ruido --repetir 20 --intervalo 3
```

Perfis: `normal`, `forca-bruta`, `alto-volume`, `conta-comprometida`,
`acesso-suspeito`, `defeito`, `repetido`, `ruido`.

Opções úteis: `--origem 203.0.113.7` fixa o IP, `--quantidade 50` muda quantos
eventos, `--repetir`/`--intervalo` fazem rodadas seguidas.

### d) Pelo console

```powershell
.\.venv\Scripts\python.exe tests\console.py
```

É um prompt que junta o mandar e o ler num lugar só: você digita, ele manda
pela API e **fica olhando até a análise responder**, imprimindo o incidente
assim que ele aparece. É o caminho mais direto para entender o sistema, e o
melhor para pôr na frente de alguém que queira mexer.

```
cyber> falha 10
10 × login_falho de 203.0.113.7
  10 evento(s) aceito(s) pela API  203.0.113.7 · 10 requisições HTTP · minuto 30/11 01:11
   nível origem          regra         o que aconteceu                     n  minuto      alerta
 + baixo 203.0.113.7     força bruta   3 senhas erradas em um minuto       4  30/11 01:11  —
 ^ medio 203.0.113.7     força bruta   5 senhas erradas em um minuto       6  30/11 01:11  alerta
 ^ alto  203.0.113.7     força bruta   10 senhas erradas em um minuto     10  30/11 01:11  alerta
```

O `+` é um incidente que nasceu; o `^` é o **mesmo** incidente subindo de
nível. Repare que o `baixo` não tem alerta e que os dois seguintes têm um
só — é a escalada inteira do slide 11 em três linhas.

| Comando | O que faz |
|---|---|
| `1` … `7` | os sete testes do plano (a numeração é a do console) |
| `falha [n]` | n senhas erradas no alvo (padrão 1) |
| `ok [n]`, `req [n]`, `admin` | login aceito, requisição, acesso a `/admin` |
| `evento TIPO [IP] [chave=valor …]` | um evento montado campo por campo |
| `alvo [IP\|novo]` | mostra ou troca a origem dos comandos acima |
| `incidentes [n]` · `ver N` | a lista e o detalhe de um incidente |
| `acompanhar` | fica mostrando o que chega, até `Ctrl+C` |
| `filas` · `limpar` · `status` | quanto há em cada fila, esvaziar, conferir o ambiente |
| `plano` · `ajuda` · `sair` | |

O **alvo** é a origem padrão, `203.0.113.7`, a mesma do painel. Como ela não
muda, dois comandos seguidos no mesmo minuto somam no mesmo contador: é assim
que se vê o nível subir na mão. `alvo novo` sorteia outro IP para começar do
zero sem precisar limpar nada.

Também roda um comando só, sem entrar no prompt — útil para colar num script:

```powershell
.\.venv\Scripts\python.exe tests\console.py 2
```

```powershell
.\.venv\Scripts\python.exe tests\console.py falha 5
```

Opções: `--alvo 203.0.113.9` começa com outra origem, `--espera 60` dá mais
tempo à análise antes de devolver o prompt, `--api` aponta para outro
endereço, `--sem-cor` tira as cores.

### e) Pela tela de login

Os quatro caminhos acima inventam a origem do evento: quem manda escolhe o IP
que quer. Este não. No painel, o teste **Login real** (tecla `1`) abre uma
tela de login na coluna da direita — uma aplicação de verdade, com Lambda e
tabela próprias — e cada tentativa feita ali vira um evento cuja origem é o
endereço de quem chamou, informado pelo API Gateway (rodando no Docker, é um
endereço da rede interna, do tipo `172.x`).

1. Escreva um usuário (3 letras ou mais) e uma senha (4 ou mais) e clique em
   **cadastrar**. A resposta é `201`; o mesmo nome de novo dá `409`.
2. Entre com o mesmo usuário e a senha **errada**, cinco ou seis vezes. Cada
   erro manda um `login_falho`.
3. Entre com a senha certa. Isso manda um `login_ok`.

Na terceira senha errada nasce um incidente `baixo`, na quinta ele sobe para
`medio` e gera alerta, e o acerto depois dos erros abre o `alto` de **conta
comprometida**. Tudo na tabela ao lado, enquanto a turma assiste.

Pela linha de comando é a mesma coisa:

```powershell
Invoke-RestMethod -Method Post -Uri "http://localhost:4566/restapis/cyber01/prod/_user_request_/register" -ContentType "application/json" -Body '{"usuario":"lucas","senha":"senha123"}'
```

```powershell
Invoke-RestMethod -Method Post -Uri "http://localhost:4566/restapis/cyber01/prod/_user_request_/login" -ContentType "application/json" -Body '{"usuario":"lucas","senha":"errada"}'
```

A senha errada devolve `401` com `{"entrou": false, "erro": "usuário ou senha
incorretos"}` — **a mesma resposta** que um usuário que não existe, de
propósito: respostas diferentes contariam a quem tenta adivinhar quais nomes
são válidos. O campo `vigiado` diz se o evento chegou a ser entregue ao
detector; quando ele está fora do ar, o login continua respondendo normalmente.

A senha nunca sai da aplicação: é guardada protegida por PBKDF2-SHA256 com
120 mil repetições e um sal por usuário, e o evento mandado ao detector leva
usuário, rota e resultado — nunca a senha. O porquê de cada uma dessas
escolhas está em [`arquitetura.md`](arquitetura.md), seções 2.5 e 4.5.

---

## 7. Ler o resultado

### Pelo painel

A lista à direita mostra os quatro incidentes mais recentes: nível, regra e
origem. Clicar numa linha abre o detalhe. Clicar num número do topo mostra
todos os daquele nível.

### Pela API

```powershell
curl "http://localhost:4566/restapis/cyber01/prod/_user_request_/incidents?limite=10"
```

Filtros aceitos, combináveis: `nivel`, `origem`, `regra`, `minuto`, `limite`
(padrão 50, máximo 200).

```powershell
curl "http://localhost:4566/restapis/cyber01/prod/_user_request_/incidents?nivel=alto&limite=5"
```

### Direto nos serviços

Para mostrar que o dado está mesmo lá — útil na banca:

```powershell
docker exec cybersentinel-localstack aws --endpoint-url=http://localhost:4566 dynamodb scan --table-name Incidentes --max-items 5
```

```powershell
docker exec cybersentinel-localstack aws --endpoint-url=http://localhost:4566 s3 ls s3://cybersentinel-eventos/relatorios/
```

```powershell
docker exec cybersentinel-localstack bash -c "aws --endpoint-url=http://localhost:4566 sqs get-queue-attributes --queue-url $(aws --endpoint-url=http://localhost:4566 sqs get-queue-url --queue-name fila-erros --output text) --attribute-names ApproximateNumberOfMessages"
```

### Nos registros das funções

```powershell
docker compose logs localstack | Select-String "analise:"
```

---

## Apresentar o projeto

Os slides ficam junto do simulador, em
<http://localhost:8080/apresentacao.html>.

| Tecla | O que faz |
|---|---|
| setas, espaço ou clique | passa os slides |
| `Enter` | no slide dos testes, abre o sistema ao vivo (no Login real); os outros testes são escolhidos lá |
| `1` a `8` | roda qualquer teste no simulador |
| `V` | abre o simulador sem rodar nada |
| `S` ou `Esc` | volta ao mesmo slide |
| `M` | menu com todos os slides e quem apresenta cada um |
| `F` | tela cheia |

Os slides entram animados, na ordem em que se explicam; com `?semanim` no
endereço eles entram parados.

O teste continua rodando quando se volta ao slide. Os slides são os arquivos
de `painel/slides/`; as fontes vêm do Google Fonts, então sem internet o texto
sai em Arial.

## 8. O plano de testes automatizado

```powershell
.\.venv\Scripts\python.exe tests\run_tests.py
```

Roda os cinco testes do slide 15, mais um sexto da regra de conta
comprometida, e confere cada resultado no DynamoDB, no SQS e no S3.

> **Pare o painel.** No modo automático ele envia eventos o tempo todo. Antes
> de rodar o plano, feche a aba ou passe para o manual (tecla `M`).

> **Limpe antes.** Se você já brincou com o painel ou com o gerador, pode
> haver centenas de eventos ainda na fila — e, a uma mensagem por segundo,
> os testes ficam esperando atrás deles. Um `tests\limpar.py` antes resolve,
> e é a diferença entre seis minutos e meia hora.

| # | Teste | O que manda | O que tem de acontecer |
|---|-------|-------------|------------------------|
| 1 | Tráfego normal | 20 eventos comuns de origens conhecidas | nenhum incidente |
| 2 | Força bruta | 10 logins errados da mesma origem no mesmo minuto | incidente **alto**, **um** alerta |
| 3 | Alto volume | 200 requisições em um minuto | incidente **alto** |
| 4 | Falha na análise | 1 evento com defeito | cai na **fila de erros** depois de 3 tentativas |
| 5 | Repetição | o mesmo evento, com o mesmo `event_id`, 2 vezes | **um** registro e **um** alerta |
| 6 | Conta comprometida | 6 senhas erradas e depois um login aceito | incidente **alto** |

Leva alguns minutos. O teste 3 manda 200 eventos (três minutos de fila, pelo
`batchSize=1`) e o teste 4 precisa esperar as três tentativas da análise antes
de a mensagem cair na fila de erros — entre 40 e 60 segundos.

Para rodar só alguns:

```powershell
.\.venv\Scripts\python.exe tests\run_tests.py --so 2 --so 5
```

Versão rápida do teste 3, mandando os 200 eventos em lotes:

```powershell
.\.venv\Scripts\python.exe tests\run_tests.py --rapido
```

### Três coisas que tornam os testes repetíveis

Vale saber, porque é o tipo de pergunta que a banca faz:

1. **Cada teste usa uma origem nova** (`203.0.113.X` sorteado). Duas execuções
   seguidas nunca somam contadores uma na outra.
2. **O horário vai preso ao evento.** Todos os eventos de um lote carregam o
   mesmo `horario`, então caem na mesma janela de um minuto mesmo que a
   análise só termine depois da virada do minuto.
3. **Nada de `sleep` fixo.** Os testes ficam perguntando ao DynamoDB até o
   resultado aparecer, com um limite de tempo. Em máquina lenta eles esperam
   mais; em máquina rápida terminam antes.

---

## 9. Limpar o quadro e gravar o painel

Antes de demonstrar, para começar com a tela em branco (com o painel fechado
ou no modo manual):

```powershell
.\.venv\Scripts\python.exe tests\limpar.py
```

Esvazia as filas e apaga as tabelas de incidentes, contadores e eventos
processados **sem derrubar o ambiente** — um `docker compose restart` refaria
tudo, mas leva um minuto e perde o aquecimento das funções.

Os usuários cadastrados na tela de login **não** são apagados: limpar o quadro
no meio da apresentação não deveria derrubar o login que você acabou de criar.
Para zerar isso também:

```powershell
.\.venv\Scripts\python.exe tests\limpar.py --com-usuarios
```

Para gravar um GIF do painel recebendo os eventos (é assim que o
`docs/painel.gif` foi feito):

```powershell
.\.venv\Scripts\python.exe tests\gravar.py
```

Precisa do Edge ou do Chrome e do `ffmpeg` no PATH. Ele abre o painel num
navegador sem janela, dispara os perfis e fotografa a aba uma vez por segundo.

---

## 10. Mexer no código

Depois de editar uma Lambda:

```powershell
bash atualizar-funcoes.sh analise
```

Reempacota e atualiza **só aquela função**, em segundos, sem derrubar nada.
Sem o nome, atualiza as quatro.

Depois de mexer na infraestrutura (`init/ready.d/`, `iam/`, `.env`), aí sim é
preciso refazer tudo:

```powershell
docker compose restart localstack
```

Depois de mexer no painel (`painel/`), basta recarregar a página — o Nginx
serve a pasta direto, não há build. Se mudar `painel-nginx/` ou o
`docker-compose.yml`, recrie o contêiner com `docker compose up -d`.

Para derrubar tudo:

```powershell
docker compose down
```

---

## 11. Quando der errado

**`failed to connect to the docker API`** — o Docker Desktop não está rodando.
Abra ele e espere *Engine running*.

**O painel abre mas a luz fica vermelha** — o LocalStack ainda está subindo.
Veja `docker compose logs -f localstack` e espere o `CyberSentinel pronto.`.
Se já passou disso e continua vermelho, confira o endereço no rodapé do
painel; ele é editável.

**Os incidentes atualizam, mas o mapa não se mexe** — o contêiner do painel é
anterior ao repasse `/aws/`. Rode `docker compose up -d` para recriá-lo.

**Mandei eventos e não aparece nada** — três causas, nesta ordem de
probabilidade:

1. Ainda não deu tempo. A fila entrega um evento por segundo; com 200 na
   frente, o seu espera. Veja quantos faltam:
   ```powershell
   docker exec cybersentinel-localstack bash -c "aws --endpoint-url=http://localhost:4566 sqs get-queue-attributes --queue-url $(aws --endpoint-url=http://localhost:4566 sqs get-queue-url --queue-name fila-eventos --output text) --attribute-names ApproximateNumberOfMessages"
   ```
2. O evento não cruzou nenhum limiar. Três senhas erradas dão incidente
   **baixo**, que fica registrado mas **não gera alerta** — é o combinado.
   Menos que isso não gera nada.
3. Os eventos caíram em minutos diferentes. As regras contam por origem
   **dentro de um minuto**; se você mandou cinco às 17:59:58 e cinco às
   18:00:02, são duas contagens de cinco, não uma de dez.

**Porta 8080 ou 4566 ocupada** — mude em `docker-compose.yml` e, se mudar a
4566, ajuste o endereço no rodapé do painel.

**Reiniciei e os dados sumiram** — esperado. O LocalStack gratuito não tem
persistência, e o `init/ready.d/` recria a estrutura a cada `up`. Os dados
antigos não voltam.

**O teste 4 demora muito** — é o desenho: a análise tenta três vezes antes de
desistir, e cada tentativa espera o `VisibilityTimeout` de 20 segundos. Entre
40 e 60 segundos é o normal.

---

## Em uma tela

```powershell
docker compose up -d
```

```powershell
.\.venv\Scripts\python.exe tests\limpar.py
```

```powershell
.\.venv\Scripts\python.exe tests\run_tests.py
```

Painel em <http://localhost:8080>. O desenho do sistema e o porquê de cada
escolha estão em [`arquitetura.md`](arquitetura.md).
