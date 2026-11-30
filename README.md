<div align="center">

# CyberSentinel

Detecção de ameaças em uma AWS emulada pelo LocalStack, empacotada com Docker Compose.<br>Eventos entram, alertas saem, e um painel mostra o caminho de cada um.

![Docker Compose](https://img.shields.io/badge/Docker_Compose-2496ED?style=flat-square&logo=docker&logoColor=white)
![LocalStack](https://img.shields.io/badge/LocalStack-3-4D29B4?style=flat-square)
![Python](https://img.shields.io/badge/Python-3.11-3776AB?style=flat-square&logo=python&logoColor=white)
![Nginx](https://img.shields.io/badge/Nginx-alpine-009639?style=flat-square&logo=nginx&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-sem_framework-F7DF1E?style=flat-square&logo=javascript&logoColor=black)

[Subir o ambiente](#passo-a-passo-subir-testar-parar-e-destruir) ·
[Arquitetura](#arquitetura) ·
[O painel](#o-painel-e-a-apresentação) ·
[Regras](#regras-de-detecção) ·
[Decisões](#decisões-de-projeto) ·
[Rotas](#rotas-da-api) ·
[Testes](#testes) ·
[Documento de arquitetura](docs/arquitetura.md)

<sub>Atividade de LocalStack · Computação em Nuvem · Prof. Fábio Castro · CEULP/ULBRA, Palmas-TO<br>Jonas Gabriel · Lucas Leal · Igor Gabriel</sub>

</div>

```bash
docker compose up -d
```

<img alt="Painel do CyberSentinel depois de um login invadido: o mapa dos serviços com os números reais, a tela de login e os últimos incidentes" src="docs/img/painel.jpg" width="100%">

---

## Objetivo

Montar, em uma AWS simulada no próprio computador, um sistema que usa API Gateway, Lambda, S3, SQS, SNS e DynamoDB para detectar acessos suspeitos, e mostrar como essas peças se comunicam. O comando `docker compose up -d` cria o ambiente inteiro.

### O problema

Um sistema exposto na internet recebe acessos legítimos e tentativas de ataque pelo mesmo caminho. Quem opera não consegue olhar cada acesso e só percebe o ataque quando ele já deu resultado.

O CyberSentinel acompanha o fluxo de eventos, conta o que cada origem faz dentro de um minuto e, quando o risco é médio ou alto, grava um **incidente** e envia um **alerta**. Os eventos vêm de um gerador, que cria acessos normais e ataques falsos, e de uma **tela de login de verdade**, uma aplicação própria que avisa o detector a cada tentativa.

## Pré-requisitos

**Docker** (Docker Desktop no Windows e macOS, ou Docker Engine com Compose v2 no Linux). Não é preciso conta na AWS.

O Python no computador só é necessário para os [testes por linha de comando](#testes). As fontes dos slides vêm do Google Fonts, então sem internet o texto deles sai em Arial.

## Passo a passo: subir, testar, parar e destruir

### Subir e testar

```bash
git clone https://github.com/jonasssgabriel/CyberSentinel.git
cd CyberSentinel

# 1. subir (a primeira vez baixa as imagens)
docker compose up -d

# 2. acompanhar a criação dos recursos até aparecer "CyberSentinel pronto."
docker compose logs -f localstack      # sair com Ctrl+C

# 3. mandar um evento pela API
curl -X POST "http://localhost:4566/restapis/cyber01/prod/_user_request_/events" \
  -H "content-type: application/json" \
  -d '{"tipo":"acesso_admin","origem":"203.0.113.7"}'

# 4. ver o incidente
curl "http://localhost:4566/restapis/cyber01/prod/_user_request_/incidents?limite=5"
```

No PowerShell, o passo 3 fica assim:

```powershell
Invoke-RestMethod -Method Post -ContentType "application/json" -Uri "http://localhost:4566/restapis/cyber01/prod/_user_request_/events" -Body '{"tipo":"acesso_admin","origem":"203.0.113.7"}'
```

A API responde `202` na hora. O incidente aparece alguns segundos depois, porque a análise acontece em seguida, pela fila.

| Endereço | O que é |
|---|---|
| <http://localhost:8080> | painel com o mapa do sistema |
| <http://localhost:8080/apresentacao.html> | slides junto do simulador |
| `http://localhost:4566/restapis/cyber01/prod/_user_request_` | base da API |

> [!NOTE]
> Se a porta 8080 já estiver em uso, troque `"8080:80"` por `"8081:80"` no `docker-compose.yml`.

### Parar e destruir

| Comando | O que acontece | Dados |
|---|---|---|
| `docker compose stop` | Para os contêineres | **Apagados** quando o LocalStack reinicia |
| `docker compose down` | Remove contêineres e rede | **Apagados** |
| `docker compose up -d` | Sobe de novo | A pasta `init/ready.d/` recria todos os recursos, vazios |

Não há volume de dados: no LocalStack gratuito os dados somem ao reiniciar, e o ambiente inteiro é descrito por código.

## Arquitetura

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/arquitetura-dark.svg">
  <img alt="Diagrama: o painel manda eventos ao API Gateway; a Lambda de ingestão guarda no S3 e enfileira na SQS; a Lambda de análise conta no DynamoDB e publica no SNS, que avisa a fila de alertas e a Lambda notificadora; mensagens com três falhas vão para a fila de erros; a Lambda de consulta devolve os incidentes; a Lambda de login é a aplicação vigiada." src="docs/img/arquitetura-light.svg" width="100%">
</picture>

Azul é o caminho do evento, verde é onde os dados ficam, vermelho é o desvio em caso de falha e amarelo é a aplicação vigiada.

### O caminho de um evento

```mermaid
sequenceDiagram
    autonumber
    participant C as painel ou login
    participant I as API + Lambda ingestao
    participant Q as SQS fila-eventos
    participant A as Lambda analise
    participant D as DynamoDB
    participant N as SNS alertas
    C->>I: POST /events
    I->>I: grava o evento bruto no S3
    I->>Q: coloca na fila
    I-->>C: 202 (não espera a análise)
    Q->>A: a mensagem aciona a função
    A->>D: marca o ID e soma o contador do minuto
    A->>D: grava o incidente
    A->>N: publica o alerta (risco médio ou alto)
    N-->>N: avisa a fila-alertas e o notificador
```

### Os serviços e o papel de cada um

| Serviço | O que é | No projeto |
|---|---|---|
| **API Gateway** | Porta de entrada HTTP | `/events`, `/incidents`, `/register` e `/login` |
| **Lambda** | Funções serverless | `ingestao`, `analise`, `notificador` e `consulta` formam o detector; `login` é a aplicação vigiada |
| **S3** | Armazenamento de objetos | Cada evento bruto e cada relatório de alerta |
| **SQS** | Fila de mensagens | `fila-eventos`, `fila-alertas` e `fila-erros` |
| **SNS** | Publicar e assinar | Tópico `alertas`, com dois assinantes |
| **DynamoDB** | Banco NoSQL | `Incidentes`, `Contadores`, `EventosProcessados` e `Usuarios` |
| **IAM** | Permissões | Um papel por função |
| **CloudWatch Logs** | Registros | A saída de cada função |

## O painel e a apresentação

O painel mostra o mapa em movimento: cada ponto que corre entre as peças é algo que aconteceu no LocalStack, e os números são lidos das filas, do S3 e das tabelas.

| Modo | Tecla | O que faz |
|---|---|---|
| Automático | `A` | Roda os oito testes em sequência e confere cada resultado. É como o painel abre; `?auto=0` abre parado |
| Manual | `M` | Você escolhe o teste, clicando ou com as teclas `1` a `8` |
| Passo a passo | `P` | Para em cada um dos 6 passos e mostra a prova lida do LocalStack |

A barra de espaço pausa o automático ou avança o passo a passo, `L` liga a câmera lenta e um clique em qualquer peça explica o que há dentro dela.

<div align="center">
  <img src="docs/img/passo-a-passo.jpg" alt="Modo passo a passo parado na fila, com a prova lida do LocalStack à direita" width="820">
  <br>
  <sub>Passo a passo: a explicação e o estado real da <code>fila-eventos</code></sub>
</div>

### Tela de login

O teste **Login real** abre uma aplicação de cadastro e autenticação, com Lambda e tabela próprias. No modo manual:

1. cadastre um usuário;
2. erre a senha seis vezes, sem parar;
3. entre com a senha certa.

Na terceira senha errada nasce um incidente `baixo`, na quinta ele sobe para `medio` com alerta, e o acerto depois dos erros abre o incidente `alto` de **conta comprometida**. A origem não é inventada: é o endereço de quem chamou, informado pelo API Gateway. No modo automático os campos se preenchem sozinhos.

### Slides

Em `/apresentacao.html` os slides e o simulador ficam na mesma página.

| Tecla | O que faz |
|---|---|
| setas, espaço ou clique | Passa os slides |
| `Enter` | No slide dos testes, abre o sistema ao vivo no Login real |
| `1` a `8` | Roda qualquer teste no simulador |
| `V` | Abre o simulador sem rodar nada |
| `S` ou `Esc` | Volta ao mesmo slide |
| `M` | Menu com os slides e quem apresenta cada um |
| `F` | Tela cheia |

<div align="center">
  <img src="docs/img/slides.jpg" alt="Slide com os seis passos do caminho de um evento e o conceito de cada um" width="820">
</div>

## Regras de detecção

Tudo é contado **por origem, dentro de um minuto**.

| Regra | O que é contado | Baixo | Médio | Alto |
|---|---|---|---|---|
| Força bruta | senhas erradas | 3 | 5 | 10 |
| Alto volume | requisições | | 100 | 200 |
| Conta comprometida | login aceito depois de 5 senhas erradas | | | sempre |
| Acesso suspeito | rota de administrador, origem desconhecida | | sempre | |

Médio e alto geram alerta; baixo só fica registrado. Existe **um incidente por origem, regra e minuto**: o nível sobe no mesmo registro, com um alerta só. A regra de conta comprometida também olha o minuto anterior.

## Decisões de projeto

<details open>
<summary>Processamento e dados</summary>

| Decisão | Por quê | O que quebraria sem ela |
|---|---|---|
| Fila entre a ingestão e a análise | Responder na hora e absorver picos | O cliente esperaria a análise e um pico derrubaria a entrada |
| `VisibilityTimeout` de 20 s, maior que o timeout da análise (15 s) | A mensagem não volta enquanto ainda está sendo tratada | Duas execuções pegariam a mesma mensagem |
| `batchSize=1` | Uma falha afeta só o próprio evento | Um evento com defeito arrastaria os bons para a fila de erros |
| Fila de erros depois de 3 tentativas | Falha passageira se resolve; defeito sai do caminho | A mensagem ficaria em repetição ou se perderia |
| Gravação condicional do ID do evento | A SQS pode entregar a mesma mensagem duas vezes | Contagem dobrada e alerta repetido |
| Conferir **antes** de marcar o ID | Um evento com defeito precisa falhar nas três tentativas | Ele seria ignorado na segunda e nunca chegaria à fila de erros |
| Soma com `ADD` no DynamoDB | Somar e ler o total numa só operação | Execuções simultâneas perderiam contagens |
| Janela pelo `horario` do evento | O resultado não depende da velocidade da análise | Uma rajada poderia ser partida entre dois minutos |
| Nível fora da chave do incidente | Um ataque vira uma linha só, com a gravidade atual | Um incidente e um alerta para cada nível |
| Índice `por_data` | Buscar os mais recentes por chave | Seria preciso varrer a tabela inteira |

</details>

<details>
<summary>Compose e ambiente</summary>

| Decisão | Por quê | O que quebraria sem ela |
|---|---|---|
| `SERVICES` só com o que o projeto usa | Ambiente menor e mais claro | Serviços ligados sem uso |
| Socket do Docker no LocalStack | Cada Lambda roda no próprio contêiner | As funções não seriam executadas |
| Scripts em `init/ready.d/` | O ambiente é recriado por código a cada subida | Recursos criados à mão sumiriam ao reiniciar |
| `_custom_id_` na API | O endereço não muda entre subidas | O painel perderia a API a cada `up` |
| Nginx repassando `/aws/` só para quatro leituras | O painel observa o sistema sem poder alterá-lo | O navegador teria acesso de escrita ao LocalStack |

</details>

## Quando algo falha ou se repete

| Situação | O que o sistema faz | Como ver |
|---|---|---|
| Evento com defeito | A análise falha, a SQS devolve a mensagem e, na terceira vez, ela vai para a `fila-erros` | Teste **Falha na análise** (`7`), cerca de 1 minuto |
| Mesmo evento duas vezes | O ID já está em `EventosProcessados`; a segunda cópia é ignorada | Teste **Repetição** (`6`) |
| Pico de acessos | A ingestão aceita tudo e a fila segura o excesso | Teste **Alto volume** (`8`), alguns minutos |
| Detector fora do ar | O login continua autenticando e só registra que não conseguiu avisar | `lambdas/login/handler.py` |

## Rotas da API

| Método | Rota | O que faz |
|---|---|---|
| `POST` | `/events` | Recebe um evento ou uma lista (até 500). `tipo` e `origem` são obrigatórios. Responde `202` |
| `GET` | `/incidents` | Lista os incidentes mais recentes; `?limite=N` |
| `POST` | `/register` | Cadastra um usuário na aplicação vigiada |
| `POST` | `/login` | Confere a senha e avisa o detector com `login_ok` ou `login_falho` |

Tipos de evento: `login_falho`, `login_ok`, `requisicao` e `acesso_admin`. Os formatos completos estão em [`docs/arquitetura.md`](docs/arquitetura.md#3-a-api).

## Testes

Todos os caminhos passam pela mesma API; nenhum escreve direto na fila ou na tabela. Para os comandos abaixo, crie uma vez o ambiente Python:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r tests\requirements.txt
```

| Ferramenta | Comando | Para quê |
|---|---|---|
| Plano automatizado | `.\.venv\Scripts\python.exe tests\run_tests.py` | Roda os seis testes e confere DynamoDB, SQS e S3 |
| Console | `.\.venv\Scripts\python.exe tests\console.py` | Manda eventos e espera a análise responder; `ajuda` lista os comandos |
| Gerador | `.\.venv\Scripts\python.exe tests\gerador.py --perfil forca-bruta` | Cria tráfego normal e ataques falsos |
| Limpeza | `.\.venv\Scripts\python.exe tests\limpar.py` | Esvazia filas e tabelas sem derrubar o ambiente |

Perfis do gerador: `normal`, `forca-bruta`, `alto-volume`, `conta-comprometida`, `acesso-suspeito`, `defeito`, `repetido` e `ruido`.

| # | Teste | Enviado | Esperado |
|---|---|---|---|
| 1 | Tráfego normal | 20 eventos comuns | Nenhum incidente |
| 2 | Força bruta | 10 logins errados | Incidente alto e um alerta |
| 3 | Alto volume | 200 requisições em 1 minuto | Incidente alto |
| 4 | Falha na análise | Evento com defeito | Vai para a fila de erros |
| 5 | Repetição | O mesmo evento 2 vezes | Um registro e um alerta |
| 6 | Conta comprometida | 6 senhas erradas e um acerto | Incidente alto |

> [!TIP]
> Rode `tests\limpar.py` antes do plano de testes. A fila entrega uma mensagem por vez, e uma rodada de alto volume deixa centenas esperando.

Os passos detalhados estão em [`docs/como-rodar.md`](docs/como-rodar.md).

## Segurança

- **Permissões mínimas:** cada função tem o próprio papel e a própria política em `iam/`, sem `"Resource": "*"`.
- **Bucket privado:** acesso público bloqueado, criptografia em repouso e versionamento.
- **Senhas:** guardadas apenas como PBKDF2-HMAC-SHA256, com sal por usuário. A senha nunca entra no evento mandado ao detector.
- **Aplicação isolada:** a função `login` só enxerga a tabela `Usuarios`.
- **Credenciais de teste:** o `.env` traz `test`/`test`, como na aula, e nomes de recursos. Nenhuma chave real.

> [!IMPORTANT]
> O LocalStack gratuito **não aplica** as políticas de IAM. Elas estão escritas porque valeriam na AWS de verdade.

## Verificação rápida

<details>
<summary>Comandos para conferir o ambiente</summary>

```bash
docker compose ps                                                    # os dois contêineres no ar
docker compose exec localstack awslocal lambda list-functions --query "Functions[].FunctionName"
docker compose exec localstack awslocal sqs list-queues              # três filas
docker compose exec localstack awslocal dynamodb list-tables         # quatro tabelas
docker compose exec localstack awslocal sns list-topics              # alertas
docker compose exec localstack awslocal s3 ls                        # cybersentinel-eventos
```

Depois de mexer no código de uma Lambda, `bash atualizar-funcoes.sh analise` atualiza só aquela função.

</details>

## Estrutura do repositório

```
CyberSentinel/
├── docker-compose.yml        # LocalStack e painel
├── .env                      # nomes dos recursos e credenciais de teste
├── atualizar-funcoes.sh      # atualiza Lambdas sem derrubar o ambiente
├── init/ready.d/             # cria S3, SQS, SNS, DynamoDB, Lambdas e API
├── iam/                      # uma política por função
├── lambdas/
│   ├── comum.py              # código compartilhado
│   ├── ingestao/             # guarda no S3, enfileira, responde 202
│   ├── analise/              # conta, decide o risco, grava, alerta
│   ├── notificador/          # recebe o alerta e guarda o relatório
│   ├── consulta/             # devolve os incidentes
│   └── login/                # aplicação vigiada
├── painel/
│   ├── index.html            # simulador
│   ├── apresentacao.html     # slides junto do simulador
│   ├── js/                   # mapa, modos, testes e apresentação
│   ├── slides/               # um arquivo por slide
│   ├── fontes/
│   └── icones/
├── painel-nginx/             # repasse só de leitura ao LocalStack
├── tests/                    # plano de testes, console, gerador e limpeza
├── docs/
│   ├── img/                  # diagramas e capturas
│   ├── arquitetura.md        # definição e arquitetura
│   ├── como-rodar.md         # passo a passo detalhado
│   └── roteiro-demonstracao.md
└── README.md
```

## Limitações conhecidas

Este é um protótipo local.

- **Permissões:** o IAM não é aplicado no LocalStack gratuito.
- **Dados:** somem quando o contêiner reinicia; só a estrutura é recriada.
- **API:** é REST (v1), porque a API HTTP (v2) é recurso pago no LocalStack.
- **Janela fixa:** nove tentativas em um minuto e nove no seguinte não chegam a 10. Uma janela deslizante resolveria, ao custo de guardar cada evento.
- **Detecção por contagem:** o conteúdo do acesso não é analisado, e um ataque lento passa.
- **Painel sem autenticação:** roda só na máquina de quem desenvolve.
- **Paridade:** o LocalStack imita a AWS, mas não é 100% igual a ela.
