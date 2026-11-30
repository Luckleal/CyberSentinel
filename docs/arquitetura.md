# CyberSentinel — definição e arquitetura

**Detecção de ameaças em uma AWS emulada pelo LocalStack**
Computação em Nuvem · 2026/2
Jonas Gabriel · Lucas Leal · Igor Gabriel

Este é o documento de definição e arquitetura do projeto. Ele descreve o que o
sistema faz, de que peças é feito, como os dados são guardados, como o risco é
decidido e como tudo isso é testado. A proposta apresentada em sala está em
`../CyberSentinel.pdf`; aqui ela aparece implementada, e cada decisão de
implementação está justificada.

---

## 1. Definição do projeto

### 1.1 O problema

Um sistema exposto na internet recebe acessos legítimos e tentativas de ataque
pelo mesmo caminho. Quem opera o sistema não consegue olhar cada acesso: só
percebe o ataque quando ele já deu resultado. O que falta é alguém olhando o
fluxo de eventos e dizendo, em tempo real, **de onde está vindo risco**.

### 1.2 O que o CyberSentinel faz

Eventos entram, alertas saem.

1. um gerador cria acessos normais e ataques falsos;
2. o sistema conta os eventos de cada origem dentro de uma janela de um minuto;
3. quatro regras simples transformam essas contagens em um nível de risco;
4. risco médio ou alto vira um **incidente** gravado e um **alerta** enviado;
5. um painel mostra os incidentes.

### 1.3 Escopo

**Está no escopo:** receber eventos por uma API HTTP, guardar o evento bruto,
analisar de forma assíncrona, decidir o risco por regras de contagem, registrar
o incidente, avisar os interessados, e uma tela que mostra o resultado e dispara
os testes.

**Não está no escopo:** bloquear o atacante, aprendizado de máquina, detecção
baseada em conteúdo (payload), autenticação de usuários do painel, alta
disponibilidade real. O ambiente é o LocalStack, que emula a AWS no computador
de quem desenvolve.

### 1.4 Por que nuvem, e por que estes serviços

O projeto não precisa de um servidor ligado o tempo todo: precisa de código que
só rode quando chega um evento. É o caso típico de **serverless** e de
**orientação a eventos**. A fila entre a ingestão e a análise é o que permite
responder ao cliente sem esperar pela análise (**desacoplamento**) e absorver
picos (**elasticidade**). Esses conceitos aparecem nomeados na seção 8.

---

## 2. Arquitetura

### 2.1 Quem fala com quem

```
            ┌──────────────┐
            │    Painel    │  Nginx · :8080
            └──────┬───────┘
                   │  POST /events          GET /incidents
                   ▼                                 ▲
            ┌──────────────────────────────────────────────┐
            │              API Gateway (REST)              │
            └──────┬───────────────────────────────┬───────┘
                   ▼                               │
          ┌─────────────────┐                      │
          │ Lambda ingestao │                      │
          └───┬─────────┬───┘                      │
              │         │                          │
      ┌───────▼──┐   ┌──▼──────────────┐           │
      │    S3    │   │ SQS fila-eventos│           │
      │ eventos  │   └──┬──────────────┘           │
      │ e        │      │                          │
      │relatórios│      ▼                 ┌────────┴────────┐
      └────▲─────┘  ┌─────────────────┐   │ Lambda consulta │
           │        │ Lambda analise  │   └────────┬────────┘
           │        └──┬───────┬──────┘            │
           │           │       │              ┌────▼─────────────┐
           │           │       │              │ DynamoDB         │
           │           │       └─────────────►│ Incidentes       │
           │           │                      │ Contadores       │
           │           │                      │ EventosProcessados│
           │           ▼                      └──────────────────┘
           │      ┌──────────────┐
           │      │ SNS alertas  │
           │      └──┬────────┬──┘
           │         │        │
           │  ┌──────▼─────┐  ▼ ┌────────────────────┐
           └──┤  Lambda    │    │ SQS fila-alertas   │
              │notificador │    │ histórico          │
              └────────────┘    └────────────────────┘

       (falhou 3 vezes na análise)──► SQS fila-erros (DLQ)
```

Tudo roda na AWS emulada pelo LocalStack, em `localhost:4566` — uma porta só
para todos os serviços.

O desenho acima é o caminho dos dados. À parte dele, o painel **observa** o
sistema para animar o mapa na tela: lê os registros das Lambdas (CloudWatch
Logs), o tamanho das filas, a lista de arquivos do S3 e as tabelas. Essas
leituras passam pelo Nginx do painel (`/aws/`), que só deixa passar essas
quatro operações. O painel não grava nada por esse caminho e não decide risco:
é um recurso de demonstração, que numa AWS de verdade seria feito com
credenciais próprias, só de leitura.

### 2.2 O caminho de um evento

| # | Etapa | Quem faz | O que acontece |
|---|-------|----------|----------------|
| 1 | Entrada | painel ou gerador | `POST /events` com o evento em JSON |
| 2 | Porta | API Gateway | recebe e entrega à Lambda de ingestão |
| 3 | Ingestão | Lambda `ingestao` | guarda o evento bruto no S3, põe na fila, responde `202` na hora |
| 4 | Fila | SQS `fila-eventos` | segura o evento até a análise estar pronta |
| 5 | Análise | Lambda `analise` | confere, soma o contador do minuto, decide o risco |
| 6 | Incidente | DynamoDB `Incidentes` | o incidente é aberto ou tem o nível elevado |
| 7 | Alerta | SNS `alertas` | risco médio ou alto é publicado no tópico |
| 8 | Avisados | SQS `fila-alertas` + Lambda `notificador` | os dois assinantes recebem a mesma cópia |
| 9 | Relatório | S3 `relatorios/` | o notificador guarda o aviso |
| 10 | Consulta | Lambda `consulta` | o painel pede `GET /incidents` e mostra a lista |

A ingestão responde no passo 3. Os passos 5 a 9 acontecem depois, sozinhos.
É por isso que o painel pode mostrar o incidente um instante depois: é
consistência eventual, e é de propósito.

### 2.3 Os serviços e o papel de cada um

| Serviço | O que é | No projeto |
|---------|---------|------------|
| **API Gateway** | porta de entrada HTTP | `POST /events`, `GET /incidents` e, para a aplicação vigiada, `POST /register` e `POST /login` |
| **Lambda** | funções sem servidor | quatro funções no detector — ingestão, análise, notificador, consulta — e uma quinta, `login`, que é a aplicação vigiada, não parte dele |
| **S3** | armazenamento de objetos | cada evento bruto e cada relatório de alerta |
| **SQS** | fila de mensagens | `fila-eventos`, `fila-alertas` e a fila de erros |
| **SNS** | avisos (publicar/assinar) | tópico `alertas`, com dois assinantes |
| **DynamoDB** | banco NoSQL de chave e valor | incidentes, contadores e idempotência |
| **IAM** | permissões | um papel por função, com permissões mínimas |
| **CloudWatch Logs** | registros | a saída de cada função |

### 2.4 As quatro funções

| Função | Disparada por | Timeout | O que faz |
|--------|---------------|---------|-----------|
| `ingestao` | API Gateway (`POST /events`) | 15 s | completa o que falta no evento, grava no S3, enfileira, responde `202` |
| `analise` | SQS `fila-eventos` (lote de 1) | 15 s | confere, garante idempotência, conta, decide o risco, grava o incidente, publica o alerta |
| `notificador` | SNS `alertas` | 15 s | registra o alerta e guarda o relatório no S3 |
| `consulta` | API Gateway (`GET /incidents`) | 15 s | devolve os incidentes mais recentes pelo índice `por_data` |

A ingestão é **permissiva** de propósito: aceita o evento como ele vem. A
análise é **rigorosa**: um evento com defeito levanta exceção. Essa divisão é o
que faz o teste 4 funcionar de verdade — se a ingestão recusasse o evento com
defeito, ele nunca chegaria à fila e nunca cairia na fila de erros.

### 2.5 A aplicação vigiada

As quatro funções acima são o CyberSentinel. Existe ainda uma quinta, `login`,
que **não faz parte dele**: é uma aplicação comum — cadastro e autenticação —
colocada ali para que os eventos tenham uma procedência real.

| Função | Disparada por | Timeout | O que faz |
|--------|---------------|---------|-----------|
| `login` | API Gateway (`POST /register`, `POST /login`) | 20 s | cadastra o usuário, confere a senha e avisa o CyberSentinel por `POST /events` |

```
      alguém erra a senha
              │
              ▼
      ┌───────────────┐   confere   ┌──────────┐
      │ Lambda login  │────────────►│ Usuarios │
      └───────┬───────┘             └──────────┘
              │ POST /events  (login_falho, origem, usuário — nunca a senha)
              ▼
         o resto do sistema, sem saber que existe um login
```

O ponto não é o login em si: é que ele conversa com o detector **pela API
pública**, como qualquer cliente. Disso decorrem três coisas que valem para
um sistema de verdade:

* **O detector não conhece a aplicação.** Trocar esta tela por um sistema
  real não exigiria mudar uma linha das outras quatro funções. Qualquer
  programa que saiba fazer um `POST` vira um produtor de eventos.
* **A aplicação não conhece o detector.** Ela não lê tabela nem escreve em
  fila; o papel IAM de `login` dá acesso **somente** à tabela `Usuarios`. Se
  essa função for comprometida, o atacante não alcança os incidentes.
* **A telemetria é melhor esforço.** Se o CyberSentinel estiver fora do ar, o
  login continua autenticando e apenas registra que não conseguiu avisar. Um
  sistema de segurança que derruba a aplicação quando ele mesmo cai causa
  mais dano do que previne.

Duas decisões de segurança dentro da própria função:

* **A senha nunca entra no evento.** Vão o tipo, a origem e o nome do
  usuário. Um registro central que carregasse senhas seria, ele próprio, o
  vazamento que deveria detectar.
* **A senha não é guardada.** Fica o PBKDF2-HMAC-SHA256 dela, com 120 mil
  repetições e um sal aleatório por usuário, comparado com `compare_digest`
  para que o tempo da resposta não entregue quanto a senha acertou. Usuário
  inexistente e senha errada devolvem a **mesma** resposta, para que ninguém
  descubra quais nomes existem antes de começar a chutar.

---

## 3. A API

Base: `http://localhost:4566/restapis/cyber01/prod/_user_request_`

O `cyber01` é fixo: o LocalStack aceita a tag `_custom_id_` ao criar a REST
API, então o endereço do painel não muda a cada `docker compose up`.

### 3.1 `POST /events`

Corpo: um evento, ou uma lista de até 500 eventos.

```json
{
  "event_id": "b7c1f0de-4a2e-4f55-9d1b-7c2a9f3e6d10",
  "tipo": "login_falho",
  "origem": "203.0.113.7",
  "usuario": "admin",
  "horario": "2026-11-29T14:05:03+00:00",
  "rota": "/admin"
}
```

| Campo | Obrigatório | Observação |
|-------|-------------|------------|
| `event_id` | não | a ingestão gera um UUID se faltar; é a chave da idempotência |
| `tipo` | **sim** | `login_falho`, `login_ok`, `requisicao` ou `acesso_admin` |
| `origem` | **sim** | o IP; se faltar, a ingestão usa o IP de quem chamou |
| `horario` | não | ISO 8601; se faltar, a ingestão usa o instante da chegada |
| `usuario` | não | só informativo |
| `rota` | não | só informativo |

Resposta `202 Accepted`:

```json
{ "recebidos": 1, "eventos": [{ "event_id": "b7c1...", "s3": "eventos/2026/11/29/14/b7c1....json" }] }
```

É `202`, e não `200`, porque o evento foi aceito mas ainda não foi analisado.

### 3.2 `GET /incidents`

Parâmetros: `limite` (padrão 50, máximo 200), `nivel`, `origem`, `regra`,
`minuto`.

```json
{
  "incidentes": [
    {
      "incidente_id": "203.0.113.7#forca_bruta#2026-11-29T14:05",
      "origem": "203.0.113.7",
      "regra": "forca_bruta",
      "nivel": "alto",
      "total": 10,
      "eventos": 8,
      "motivo": "10 senhas erradas em um minuto",
      "minuto": "2026-11-29T14:05",
      "criado_em": "2026-11-29T14:05:11+00:00",
      "alertado": true
    }
  ],
  "total": 1,
  "resumo": { "alto": 1, "medio": 0, "baixo": 0 },
  "alertados": 1
}
```

### 3.3 `POST /register` e `POST /login` — a aplicação vigiada

Estas duas rotas **não são do CyberSentinel**. São da aplicação que ele
vigia, e estão na mesma API só porque é o mesmo ambiente.

```json
{ "usuario": "lucas", "senha": "senha123" }
```

| Rota | Resposta | Quando |
|------|----------|--------|
| `POST /register` | `201 {"usuario": "...", "criado": true}` | cadastrado |
| | `409 {"erro": "esse usuário já existe"}` | nome ocupado |
| | `400` | usuário com menos de 3 letras ou senha com menos de 4 |
| `POST /login` | `200 {"entrou": true, "origem": "...", "vigiado": true}` | senha certa |
| | `401 {"entrou": false, "erro": "usuário ou senha incorretos"}` | senha errada **ou usuário inexistente** |

O campo `vigiado` diz se o evento chegou a ser entregue ao CyberSentinel. É
`false` quando o detector está fora do ar — e, mesmo assim, o login responde
normalmente.

A `origem` que vai no evento é o `sourceIp` que o próprio API Gateway informa:
o endereço de quem mandou a requisição, não um valor escolhido pelo
cliente (rodando no Docker, é um endereço da rede interna, do tipo `172.x`). É a diferença entre esta rota e o gerador de tráfego, onde a origem
é inventada.

As rotas também aceitam `OPTIONS` e devolvem os cabeçalhos de CORS: o
painel está em `:8080` e a API em `:4566`, que para o navegador são origens
diferentes.

---

## 4. Os dados

### 4.1 `Incidentes` — o histórico mostrado no painel

| | |
|---|---|
| Chave de partição | `incidente_id` = `origem#regra#minuto` |
| Índice `por_data` | partição `particao` (valor fixo `"TODOS"`), ordenação `criado_em` |
| Cobrança | por uso (`PAY_PER_REQUEST`) |

Atributos: `origem`, `regra`, `nivel`, `ordem` (1 baixo, 2 médio, 3 alto),
`total`, `eventos`, `motivo`, `usuario`, `minuto`, `criado_em`,
`atualizado_em`, `alertado`, `alertado_em`.

**Por que o nível não entra na chave.** O slide 12 propõe
`origem + regra + minuto + nível`. Com o nível na chave, uma origem que erra a
senha 10 vezes geraria **dois** incidentes (um médio ao passar de 5, outro alto
ao passar de 10) e **dois** alertas — mas o teste 2 do slide 15 espera
"Incidente Alto e **um** alerta". O mesmo valeria para as 200 requisições do
teste 3, que cruzam 100 no caminho.

A chave aqui é `origem + regra + minuto`, e o nível é um atributo que **sobe no
lugar**: a mesma origem violando a mesma regra no mesmo minuto é um incidente
só, que vai de baixo a médio a alto conforme a contagem cresce. Assim os dois
slides passam a concordar, e o painel mostra o que um analista quer ver: uma
linha por ataque, com a gravidade atual.

**Por que existe o índice `por_data`.** O painel quer os incidentes mais
recentes. Sem índice só restaria varrer a tabela inteira (`scan`), que fica
mais lento conforme a tabela cresce. Com uma partição fixa e ordenação por
data, pegar os últimos N é uma consulta por chave.

### 4.2 `Contadores` — quantos eventos em cada minuto

| | |
|---|---|
| Chave de partição | `chave` = `origem#regra#minuto` |
| Expiração (TTL) | atributo `expira_em`, 15 minutos |

O atributo `total` é somado com `ADD` e `ReturnValues=UPDATED_NEW`: o DynamoDB
soma e devolve o valor novo numa única operação. Duas invocações simultâneas
nunca leem o mesmo total nem perdem uma contagem — o que aconteceria se o
código fizesse "ler, somar 1, gravar".

O TTL existe porque um contador de minuto não interessa depois: o próprio
DynamoDB apaga, sem código nosso e sem custo.

### 4.3 `EventosProcessados` — idempotência

| | |
|---|---|
| Chave de partição | `event_id` |
| Expiração (TTL) | atributo `expira_em`, 15 minutos |

A gravação é condicional (`attribute_not_exists(event_id)`). Quem conseguir
gravar processa; quem não conseguir sabe que aquele evento já foi visto e para
ali. É isso que faz o mesmo evento, chegando duas vezes, contar uma vez só.

### 4.4 S3

| Prefixo | Conteúdo |
|---------|----------|
| `eventos/AAAA/MM/DD/HH/<event_id>.json` | o evento bruto, como chegou |
| `relatorios/AAAA/MM/DD/<incidente>.json` | o alerta, guardado pelo notificador |

O bucket é privado, com criptografia em repouso e versionamento ligados.

### 4.5 `Usuarios` — a aplicação vigiada

Chave: `usuario`. Não tem TTL: usuário cadastrado fica até o ambiente ser
derrubado.

| Campo | Exemplo |
|-------|---------|
| `usuario` | `lucas` |
| `senha` | `pbkdf2_sha256$120000$<sal>$<derivada>` |
| `criado_em` | `2026-11-30T01:39:00+00:00` |

O campo `senha` não guarda a senha: guarda o resultado do PBKDF2 sobre ela,
com um sal aleatório de 16 bytes. De lá não se volta ao original, e dois
usuários com a mesma senha têm valores diferentes guardados. Quem levar esta
tabela não leva as senhas de ninguém.

Esta é a única tabela que a função `login` enxerga, e nenhuma das outras
funções tem permissão sobre ela.

---

## 5. Como o risco é decidido

Tudo é contado **por origem, dentro de uma janela de um minuto**.

| Regra | O que é contado | Baixo | Médio | Alto |
|-------|-----------------|-------|-------|------|
| `forca_bruta` | senhas erradas (`login_falho`) | 3 | 5 | 10 |
| `alto_volume` | requisições (qualquer evento) | — | 100 | 200 |
| `conta_comprometida` | `login_ok` depois de 5 senhas erradas | — | — | sempre |
| `acesso_suspeito` | `acesso_admin` de origem desconhecida | — | sempre | — |

**Médio e alto geram alerta. Baixo só fica registrado** — é a frase do slide 11
("com 3 ou 4 senhas erradas o risco é baixo: só fica registrado"), e aqui ela
significa que o incidente aparece no painel marcado como baixo, sem alerta
nenhum. Quem preferir o painel apenas com médio e alto põe `REGISTRAR_BAIXO=0`
no ambiente da Lambda de análise.

**A janela de um minuto** é a do `horario` que vem no evento, não a do instante
em que a análise roda. É o que torna o resultado estável: se a janela fosse o
instante do processamento, uma rajada de 200 requisições poderia ser partida
entre dois minutos só porque a análise ficou um pouco atrás.

**`conta_comprometida` e a virada do minuto.** A regra procura 5 senhas erradas
no minuto do `login_ok`; se não achar, olha o minuto anterior. Uma sequência de
erros que termina em acerto cruza a virada do minuto com frequência, e sem esse
cuidado a regra simplesmente não dispararia. O limiar é o mesmo do slide 11.

**Alerta no máximo uma vez por incidente.** O atributo `alertado` começa
`false`; quem conseguir virá-lo para `true` numa gravação condicional é quem
publica no SNS. Vale também quando o incidente sobe de médio para alto: o
alerta já saiu, não sai de novo.

**Origens conhecidas** são as da variável `ORIGENS_CONHECIDAS` no `.env`
(`10.0.0.1`, `10.0.0.2`, `192.168.0.10`). Os IPs usados nos ataques falsos
estão nas faixas `203.0.113.0/24` e `198.51.100.0/24`, reservadas pela IANA
justamente para documentação e exemplos.

---

## 6. Quando algo falha ou se repete

### 6.1 Tolerância a falhas

A Lambda de análise levanta exceção quando o evento não passa pela conferência.
O SQS devolve a mensagem à fila, a função tenta de novo e, **depois de três
tentativas** (`maxReceiveCount=3`), a mensagem vai para a `fila-erros`, a Dead
Letter Queue. Nada se perde: a mensagem fica lá, com o conteúdo original, para
ser examinada.

Dois números têm de estar de acordo:

* `VisibilityTimeout` da `fila-eventos`: **20 s**
* timeout da Lambda de análise: **15 s**

A visibilidade precisa ser maior que o timeout da função, senão o SQS
entregaria a mesma mensagem a uma segunda invocação enquanto a primeira ainda
está rodando. Por outro lado, quanto maior a visibilidade, mais tempo a
mensagem leva para chegar à fila de erros (são três tentativas espaçadas por
esse tempo) — com 20 s, o teste 4 termina em cerca de 40 a 60 segundos.

O mapeamento entre a fila e a função usa **`batchSize=1`**: uma mensagem por
invocação. Com lote maior, um único evento com defeito faria o lote inteiro
falhar e mensagens boas iriam para a fila de erros junto com a ruim.

### 6.2 Ordem das operações na análise

```
conferir  →  reivindicar (idempotência)  →  processar
```

Essa ordem importa. Se a marca de "processado" fosse gravada antes da
conferência, um evento com defeito seria marcado na primeira tentativa e as
duas tentativas seguintes o ignorariam em silêncio: ele nunca chegaria à fila
de erros, e o teste 4 passaria sem que o mecanismo funcionasse. E quando o
processamento falha no meio, a marca é apagada antes de a exceção subir, para
que a tentativa seguinte encontre o evento como novo.

---

## 7. Segurança

A nuvem cuida da infraestrutura; o acesso é responsabilidade nossa.

* **Permissões mínimas.** Cada função tem o seu papel IAM e a sua política, em
  `iam/`. A ingestão pode gravar no bucket e mandar para a `fila-eventos` — e
  mais nada: não lê nenhuma tabela nem publica no tópico. A consulta só pode
  ler a tabela de incidentes e o índice. Nenhuma política usa `"Resource": "*"`;
  os ARNs são montados a partir dos nomes do `.env` na hora de subir.
* **Bucket privado.** Acesso público bloqueado nas quatro chaves, criptografia
  em repouso e versionamento ligados. É a lição do bucket vazado da primeira
  aula.
* **Credenciais de teste.** `test` / `test`, como na aula. Nenhuma chave real
  entra neste repositório. O `.env` guarda nomes de recursos, não segredos.
* **A fila de alertas tem política.** O tópico SNS só pode escrever nela se o
  ARN de origem for o do tópico.

Vale registrar o que o slide 08 já dizia: **o LocalStack gratuito não bloqueia
nada por IAM**. As políticas estão escritas de todo modo, porque é o que
tornaria o projeto correto na AWS de verdade — e porque é justamente a parte
que é responsabilidade de quem desenvolve.

---

## 8. Conceitos de nuvem, e onde aparecem

| Conceito | Onde |
|----------|------|
| **Serverless** | cinco Lambdas; nenhum servidor para cuidar |
| **Orientação a eventos** | a ingestão enfileira, a fila dispara a análise, a análise publica, o SNS dispara o notificador |
| **Desacoplamento** | a ingestão responde `202` sem esperar a análise |
| **Elasticidade** | no pico, a fila absorve; na AWS real, as funções escalam |
| **Consistência eventual** | o painel mostra o incidente um instante depois; os testes esperam, não dormem |
| **Armazenamento de objetos** | cada evento bruto e cada relatório no S3 |
| **Idempotência** | `EventosProcessados` com gravação condicional |
| **Tolerância a falhas** | três tentativas e a Dead Letter Queue |
| **Responsabilidade compartilhada** | a AWS cuida da infraestrutura; as permissões são nossas |
| **OpEx** | paga-se por uso (`PAY_PER_REQUEST`); no LocalStack, custo zero |

---

## 9. O ambiente

`docker-compose.yml` sobe dois contêineres:

| Contêiner | Imagem | Porta | Papel |
|-----------|--------|-------|-------|
| `cybersentinel-localstack` | `localstack/localstack:3` | 4566 | a AWS emulada |
| `cybersentinel-painel` | `nginx:alpine` | 8080 | serve o painel e repassa as leituras `/aws/` |

* `SERVICES` liga só os serviços que o projeto usa.
* O socket do Docker é montado porque cada Lambda roda no seu próprio
  contêiner.
* **Não há volume de dados.** No LocalStack gratuito os dados somem ao
  reiniciar, e é a pasta `init/ready.d/` que recria tudo quando o ambiente
  sobe — o que também é uma garantia útil: o ambiente é descrito por código, e
  não por cliques.

Os scripts rodam em ordem:

| Script | O que cria |
|--------|-----------|
| `00-comum.sh` | definições compartilhadas (só é lido pelos outros) |
| `01-s3.sh` | o bucket, privado, criptografado e versionado |
| `02-sqs.sh` | a fila de erros, a `fila-eventos` com redrive e a `fila-alertas` |
| `03-sns.sh` | o tópico e a assinatura da fila de alertas |
| `04-dynamodb.sh` | as quatro tabelas, o índice `por_data` e os TTLs |
| `05-lambdas.sh` | os papéis IAM, as cinco funções, o mapeamento SQS e a assinatura da Lambda |
| `06-apigw.sh` | a REST API com id fixo, as rotas e a publicação no estágio |

---

## 10. Plano de testes

Os cinco testes do slide 15, mais um sexto para a regra de conta comprometida.
Estão em `tests/run_tests.py`, e cada um manda eventos **pela API de verdade** e
confere o resultado no DynamoDB, no SQS e no S3.

| # | Teste | Enviado | Esperado |
|---|-------|---------|----------|
| 1 | Tráfego normal | 20 eventos comuns | nenhum incidente |
| 2 | Força bruta | 10 logins errados seguidos | incidente alto e um alerta |
| 3 | Alto volume | 200 requisições em 1 minuto | incidente alto |
| 4 | Falha na análise | evento com defeito | vai para a fila de erros |
| 5 | Repetição | o mesmo evento 2 vezes | um registro e um alerta |
| 6 | Conta comprometida | 6 senhas erradas e um acerto | incidente alto |

Três cuidados que tornam os testes repetíveis:

1. **Cada teste usa uma origem nova** (um IP sorteado em `203.0.113.0/24`), para
   que duas execuções seguidas nunca somem contadores uma na outra.
2. **O horário vai preso no evento**, então todos os eventos de um teste caem na
   mesma janela de um minuto, mesmo que a análise termine depois da virada.
3. **Nenhum `sleep` fixo.** O teste pergunta ao DynamoDB até o prazo acabar. Um
   `sleep` fixo ou falha num computador lento ou desperdiça tempo num rápido.

O gerador de tráfego (`tests/gerador.py`) manda os mesmos perfis pela linha de
comando, e o painel tem um botão para cada teste. Os três caminhos usam a mesma
API: nenhum deles escreve direto na fila ou na tabela, porque aí não estaria
testando o sistema, estaria fingindo o resultado.

---

## 11. Limitações conhecidas

* **IAM não é aplicado** no LocalStack gratuito: as políticas existem, mas o
  ambiente não recusa nada. Para valer, precisariam da AWS de verdade.
* **Os dados somem** quando o contêiner reinicia; a pasta `init/` recria a
  estrutura, não o histórico.
* **API HTTP (v2) é recurso pago** no LocalStack, então a API é REST (v1) e a
  URL tem a forma `/restapis/<id>/<estágio>/_user_request_/...`.
* **A janela é fixa de um minuto**, alinhada ao relógio. Um ataque distribuído
  entre dois minutos, com 9 tentativas em cada, não cruza o limiar de 10. Uma
  janela deslizante resolveria, ao custo de guardar cada evento em vez de um
  contador.
* **A detecção é por contagem**, não pelo conteúdo do acesso. Um ataque lento e
  paciente passa.
* **O painel não tem autenticação**, porque roda só na máquina de quem
  desenvolve.

---

## 12. Como rodar

```powershell
docker compose up -d
```

Espere a última linha do registro de inicialização dizer que está pronto:

```powershell
docker compose logs -f localstack
```

Depois:

* painel: <http://localhost:8080>
* API: `http://localhost:4566/restapis/cyber01/prod/_user_request_`

Para rodar os testes (de dentro da pasta do projeto):

```powershell
.\.venv\Scripts\python.exe tests\run_tests.py
```

Para derrubar tudo:

```powershell
docker compose down
```
