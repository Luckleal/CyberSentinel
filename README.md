# CyberSentinel

**Detecção de ameaças em uma AWS emulada pelo LocalStack**
Computação em Nuvem · 2026/2 — Jonas Gabriel · Lucas Leal · Igor Gabriel

Eventos entram, alertas saem. Um gerador cria acessos normais e ataques falsos;
quatro regras medem o risco de cada origem dentro de uma janela de um minuto;
risco médio ou alto vira um incidente gravado e um alerta enviado; um painel
mostra o resultado.

Todos os serviços são da AWS (API Gateway, Lambda, S3, SQS, SNS, DynamoDB,
IAM), emulados pelo LocalStack em `localhost:4566`.

* **Passo a passo para rodar e testar:** [`docs/como-rodar.md`](docs/como-rodar.md)
* **Roteiro da apresentação:** [`docs/roteiro-demonstracao.md`](docs/roteiro-demonstracao.md)
* **Definição e arquitetura:** [`docs/arquitetura.md`](docs/arquitetura.md)
* **Proposta apresentada em sala:** `CyberSentinel.pdf`

![O painel enquanto os eventos chegam](docs/painel.gif)

Acima, uma rodada de verdade, só acelerada na reprodução: a tabela começa
vazia, aparece um acesso suspeito, uma força bruta sobe de baixo para médio e
para alto no mesmo registro — com alerta só a partir do médio — e um login
aceito depois de seis senhas erradas abre o incidente de conta comprometida.

---

## Subir o ambiente

Precisa de Docker e Docker Compose.

```powershell
docker compose up -d
```

A primeira vez baixa as imagens. Para acompanhar a criação dos recursos:

```powershell
docker compose logs -f localstack
```

Quando aparecer `CyberSentinel pronto.`, está no ar:

| | |
|---|---|
| Painel | <http://localhost:8080> |
| API | `http://localhost:4566/restapis/cyber01/prod/_user_request_` |

Para derrubar:

```powershell
docker compose down
```

Não há volume de dados: no LocalStack gratuito os dados somem ao reiniciar, e é
a pasta `init/ready.d/` que recria fila, tabelas, funções e rotas a cada
`up`. Isso é proposital — o ambiente inteiro é descrito por código.

---

## Mandar um evento na mão

```powershell
curl -X POST "http://localhost:4566/restapis/cyber01/prod/_user_request_/events" -H "content-type: application/json" -d "{\"tipo\":\"login_falho\",\"origem\":\"203.0.113.7\",\"usuario\":\"admin\"}"
```

E ver os incidentes:

```powershell
curl "http://localhost:4566/restapis/cyber01/prod/_user_request_/incidents?limite=10"
```

Tipos de evento aceitos: `login_falho`, `login_ok`, `requisicao`,
`acesso_admin`. Só `tipo` e `origem` são obrigatórios.

---

## Testar

Três caminhos, todos passando pela mesma API — nenhum escreve direto na fila
ou na tabela.

### 1. Pelo painel

<http://localhost:8080> tem um botão para cada teste do plano, com o resultado
esperado escrito no próprio botão — ou as teclas `1` a `7`, que disparam o
mesmo. Serve para a demonstração: clica, e a tabela de incidentes se preenche
sozinha. Clicar numa linha abre o detalhe do incidente, e a faixa acima da
tabela mostra os últimos 30 minutos, um bloco por minuto, pintado pelo pior
nível daquele minuto.

### 2. Limpando o quadro antes de mostrar

```powershell
.\.venv\Scripts\python.exe tests\limpar.py
```

Esvazia as filas e apaga as três tabelas sem derrubar o ambiente, para a
demonstração começar com a tela em branco. Para gravar um GIF do painel
recebendo os eventos — foi assim que o de cima foi feito:

```powershell
.\.venv\Scripts\python.exe tests\gravar.py
```

Precisa do Edge ou do Chrome instalado e do `ffmpeg` no PATH.

### 3. Pelo gerador de tráfego

```powershell
.\.venv\Scripts\python.exe tests\gerador.py --perfil forca-bruta
.\.venv\Scripts\python.exe tests\gerador.py --perfil alto-volume --paralelo 24
.\.venv\Scripts\python.exe tests\gerador.py --perfil ruido --repetir 20 --intervalo 3
```

Perfis: `normal`, `forca-bruta`, `alto-volume`, `conta-comprometida`,
`acesso-suspeito`, `defeito`, `repetido`, `ruido`.

### 4. Pelo plano de testes automatizado

```powershell
.\.venv\Scripts\python.exe tests\run_tests.py
```

Roda os cinco testes do slide 15 (mais um sexto, da regra de conta
comprometida) e confere cada resultado no DynamoDB, no SQS e no S3. Leva
alguns minutos — o teste 4 precisa esperar as três tentativas da análise antes
de a mensagem cair na fila de erros.

```powershell
.\.venv\Scripts\python.exe tests\run_tests.py --so 2 --so 5   # só dois deles
.\.venv\Scripts\python.exe tests\run_tests.py --rapido        # teste 3 em lotes
```

O ambiente Python é só para os testes (o sistema em si roda dentro do
LocalStack). Para criá-lo:

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r tests\requirements.txt
```

---

## Durante o desenvolvimento

Depois de mexer no código de uma Lambda:

```powershell
bash atualizar-funcoes.sh analise
```

Isso reempacota e atualiza só aquela função, sem derrubar o ambiente. Para
refazer tudo (recursos inclusive):

```powershell
docker compose restart localstack
```

Ver os registros de uma função:

```powershell
docker compose logs localstack | Select-String "analise:"
```

---

## As pastas

```
docker-compose.yml        os dois contêineres: LocalStack e o painel
.env                      nomes dos recursos e credenciais de teste
atualizar-funcoes.sh      reempacota e atualiza as Lambdas sem derrubar nada

init/ready.d/             o que é criado quando o ambiente sobe
  00-comum.sh               definições compartilhadas
  01-s3.sh                  bucket privado, criptografado, versionado
  02-sqs.sh                 fila de eventos, fila de alertas e a fila de erros
  03-sns.sh                 tópico de alertas
  04-dynamodb.sh            as três tabelas, o índice por_data e os TTLs
  05-lambdas.sh             papéis IAM e as quatro funções
  06-apigw.sh               POST /events e GET /incidents

iam/                      uma política de permissões mínimas por função
lambdas/
  comum.py                  o que as quatro funções compartilham
  ingestao/                 guarda no S3, enfileira, responde 202
  analise/                  conta, decide o risco, grava, alerta
  notificador/              recebe o alerta e guarda o relatório
  consulta/                 devolve os incidentes para o painel
painel/                   a tela (HTML, CSS e JS; servida pelo Nginx)
tests/
  apoio.py                  montagem e envio de eventos, leitura do resultado
  gerador.py                gerador de tráfego pela linha de comando
  run_tests.py              o plano de testes do slide 15
docs/arquitetura.md       documento de definição e arquitetura
```

---

## As regras de detecção

Tudo contado **por origem, dentro de um minuto**:

| Regra | O que é contado | Baixo | Médio | Alto |
|-------|-----------------|-------|-------|------|
| Força bruta | senhas erradas | 3 | 5 | 10 |
| Alto volume | requisições | — | 100 | 200 |
| Conta comprometida | login certo depois de 5 senhas erradas | — | — | sempre |
| Acesso suspeito | rota de admin, origem desconhecida | — | sempre | — |

Médio e alto geram alerta; baixo só fica registrado. Um incidente por
origem + regra + minuto, com o nível subindo no lugar — e **um alerta só por
incidente**, mesmo quando ele passa de médio para alto. O porquê dessa escolha
está em [`docs/arquitetura.md`](docs/arquitetura.md), seção 4.1.
