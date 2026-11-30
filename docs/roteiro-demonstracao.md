# Roteiro da demonstração

Como mostrar o CyberSentinel funcionando na frente do professor, em cerca de
oito minutos, sem depender de sorte.

A ideia central: **nada é encenado**. Todo evento sai do navegador ou do
terminal, passa pela API de verdade, atravessa fila, Lambda, banco e tópico, e
volta na tela. O professor pode escolher o IP, pode mandar o evento ele mesmo,
pode olhar o DynamoDB por baixo. É isso que separa uma demonstração de um
vídeo gravado.

E tem um momento em que nem o IP é escolhido: a tela de login (teste **Login
real**, tecla `1`) é uma aplicação de verdade. Errar a senha ali gera um
incidente cuja origem é o endereço de quem chamou, visto pelo API Gateway. É o momento mais
forte do roteiro — está em 5:00.

---

## Antes de o professor chegar (10 minutos antes)

Isto não é parte da apresentação — é preparação. Faça com calma.

**1. Suba o ambiente.** Ele leva um tempo para ficar de pé, e você não quer
esperar isso na frente de ninguém.

```powershell
cd "C:\Users\luckl\OneDrive\Documentos\CyberSentinel"
```

```powershell
docker compose up -d
```

Espere o `CyberSentinel pronto.` em `docker compose logs -f localstack` e saia
com `Ctrl+C`.

**2. Aqueça as funções.** Na primeira invocação, a Lambda de análise ainda
sobe o contêiner dela — são uns quinze segundos de nada acontecendo na tela.
Gaste esses quinze segundos agora, não depois:

```powershell
.\.venv\Scripts\python.exe tests\gerador.py --perfil forca-bruta
```

Espere o incidente aparecer no painel. Apareceu? As funções estão quentes.

A Lambda de login também sobe contêiner na primeira vez, e ela faz 120 mil
repetições de PBKDF2 por tentativa. Aqueça com um cadastro que você vai jogar
fora — cadastre `teste` pela tela de login do painel e erre a senha uma vez.

**3. Limpe o quadro.**

```powershell
.\.venv\Scripts\python.exe tests\limpar.py
```

Isto não apaga os usuários cadastrados, de propósito. Para a demonstração
começar sem nenhum, `tests\limpar.py --com-usuarios`.

**4. Arrume a tela.** Duas janelas, lado a lado:

* o navegador em <http://localhost:8080/?auto=0>, em tela cheia (`F11`);
* um PowerShell já com o `cd` feito na pasta do projeto.

A tela se ajusta sozinha ao tamanho do projetor; não precisa de zoom.

O `?auto=0` abre o painel parado, para você seguir o roteiro no seu ritmo. Se
preferir que a demonstração ande sozinha, aperte `A`: os oito testes rodam em
sequência, cada um anunciado e conferido na tela; a barra de espaço pausa para
você falar.

Para explicar com calma, aperte `P` (passo a passo) e avance com a barra de
espaço. Faça isso **antes** de disparar o alto volume: os outros testes entram
na mesma fila, atrás dos 200 eventos.

**5. Confira a hora.** As regras contam por origem **dentro de um minuto**. Se
faltarem menos de dez segundos para a virada do minuto, espere a virada antes
de disparar um teste. É a única armadilha de tempo real da demonstração.

---

## O roteiro, minuto a minuto

Os números entre colchetes são as teclas do painel. Você não precisa clicar:
`1` a `8` disparam os mesmos testes.

### 0:00 — A tela sem incidentes

Comece com a lista de incidentes vazia e explique o que o professor está vendo, apontando
para a tela:

> Este é o mapa do sistema. Cada peça é um serviço da AWS emulado pelo
> LocalStack, e os pontos que correm entre elas são coisas acontecendo de
> verdade. No topo, a contagem por nível; acima do mapa, os testes; à direita,
> a explicação do que está acontecendo e os últimos incidentes. A lista está
> vazia porque ainda não aconteceu nada.

Em cima do mapa estão os oito testes. Ao escolher um, o resultado esperado
aparece à direita antes de os eventos chegarem.
Diga que **o resultado esperado está escrito antes de o teste rodar** — não é
uma tela que se ajusta ao que aconteceu.

### 0:30 — Dispare o alto volume primeiro `[8]`

Esta é a jogada mais importante do roteiro. O teste 8 manda **200 requisições
reais**, e a fila as entrega para a análise **uma por segundo** — são uns três
minutos. Se você deixar para o fim, vai ficar esperando em silêncio.

Dispare agora e explique por que demora:

> São duzentas requisições HTTP, uma por evento. A fila entrega uma por vez
> para a análise, de propósito: assim um evento com defeito não arrasta os
> outros da mesma leva. O incidente aparece quando a contagem cruzar cem.

E siga para o próximo teste enquanto ele cozinha no fundo.

### 1:00 — Tráfego normal `[2]`

Vinte eventos comuns, de origens que o sistema conhece. **Nada acontece.**

> Vinte acessos legítimos, e a lista continua vazia. Um detector que acusa
> tudo não serve para nada. A primeira coisa que um sistema destes tem de
> provar é que fica quieto.

### 2:00 — Força bruta `[3]`

Dez senhas erradas da mesma origem, no mesmo minuto. Em poucos segundos
aparece a linha. Fique olhando para ela e narre a escalada:

> Com três senhas erradas o risco é baixo: fica registrado, **sem alerta**.
> Com cinco vira médio e sai o alerta. Com dez vira alto — e repare que é a
> **mesma linha** subindo de nível, não três linhas.

Clique na linha para abrir o detalhe. Mostre o campo `alerta`:

> Um alerta só, mesmo o incidente tendo passado por três níveis. Se cada
> escalada mandasse um alerta, o analista receberia três mensagens do mesmo
> problema. É uma decisão de projeto, está escrita na seção 4.1 do documento
> de arquitetura.

### 3:30 — O alto volume aparece

A essa altura a contagem do alto volume cruzou os limiares. Volte a ele:

> Ali está o alto volume: duzentas requisições de uma origem só em um minuto.
> Chegou sozinho enquanto a gente conversava.

### 4:30 — Acesso suspeito `[5]`

Um evento só, e é o mais rápido de todos.

> Uma rota de administração acessada a partir de uma origem que o sistema não
> conhece. Um único evento, e já é médio — aqui não é a quantidade que conta,
> é o que o evento é.

### 5:00 — A tela de login: conta comprometida, ao vivo `[1]`

Aqui o roteiro sai do gerador. Até agora todo evento tinha uma origem
inventada por quem mandou. Agora não: a tela de login, que a tecla `1` abre na
coluna da direita, é uma aplicação separada, com Lambda e tabela próprias, e
cada tentativa feita nela manda um evento ao detector com o endereço de quem
chamou, informado pelo API Gateway.

Faça na frente da turma, e vá narrando:

1. Escreva um usuário e uma senha e clique em **cadastrar**.

> Isto não é o CyberSentinel. É um sistema qualquer que quer ser vigiado por
> ele — tem a própria tabela de usuários, e guarda a senha protegida por
> PBKDF2. A senha nunca sai daqui: o evento que vai para o detector leva
> usuário, rota e resultado, nunca a senha.

2. Entre com o mesmo usuário e a senha **errada**, seis vezes, rápido.

> Na terceira errada nasce o incidente baixo. Na quinta ele sobe para médio e
> sai o alerta. E repare na origem: não é um IP que eu escolhi, é o que o API
> Gateway enxergou. Como tudo roda no Docker, aparece um endereço interno.

3. Entre com a senha **certa**.

> E agora o alto: seis senhas erradas e depois um login **aceito**. Cada coisa
> dessas isoladamente não diz muito; a sequência diz. É sempre alto.

Se a digitação atrapalhar, a tecla `[4]` faz o mesmo caminho com eventos
prontos, sete de uma vez. Use como rede de segurança, não como primeira opção:
o login à mão é o que convence.

### 6:00 — Falha na análise `[7]`

O teste mais interessante para um professor de computação em nuvem, porque
mostra o que acontece quando dá errado.

> Agora um evento com defeito, de propósito. A análise vai falhar. A mensagem
> volta para a fila, ela tenta de novo, falha de novo, tenta uma terceira vez
> — e aí vai para a fila de erros, a *dead-letter queue*. Nada se perde, e o
> sistema não entra em laço infinito.

Enquanto espera (uns 50 segundos), mostre no terminal:

```powershell
docker exec cybersentinel-localstack bash -c "aws --endpoint-url=http://localhost:4566 sqs get-queue-attributes --queue-url $(aws --endpoint-url=http://localhost:4566 sqs get-queue-url --queue-name fila-erros --output text) --attribute-names ApproximateNumberOfMessages"
```

De `0` ele vai para `1`. É uma imagem forte: o erro tem para onde ir.

### 7:00 — Repetição `[6]`

> O mesmo evento, com o mesmo identificador, mandado duas vezes — como
> aconteceria se a rede engasgasse e o cliente reenviasse. Um registro só, um
> alerta só. Idempotência.

---

## O fechamento: mostre por baixo

Até aqui o professor viu uma tela. Agora mostre que a tela não está mentindo.
No terminal:

**Os incidentes estão mesmo no DynamoDB:**

```powershell
docker exec cybersentinel-localstack aws --endpoint-url=http://localhost:4566 dynamodb scan --table-name Incidentes --max-items 3
```

**Os eventos brutos estão no S3, particionados por hora:**

```powershell
docker exec cybersentinel-localstack aws --endpoint-url=http://localhost:4566 s3 ls --recursive s3://cybersentinel-eventos/eventos/ | Select-Object -Last 5
```

**O SNS entregou para os dois assinantes** — a fila de alertas e a Lambda
notificadora, que gravou um relatório:

```powershell
docker exec cybersentinel-localstack aws --endpoint-url=http://localhost:4566 s3 ls s3://cybersentinel-eventos/relatorios/
```

E termine com a frase que amarra tudo:

> São sete serviços da AWS conversando: API Gateway, Lambda, S3, SQS, SNS,
> DynamoDB e IAM. Nenhum deles sabe da existência dos outros — cada um recebe
> uma mensagem e faz a sua parte. Por isso dá para trocar qualquer um deles
> sem mexer no resto.

---

## Se o professor quiser pôr a mão

Esta é a melhor coisa que pode acontecer, e vale **oferecer** antes que ele
peça. Entregue o teclado:

> O senhor escolhe o IP.

```powershell
Invoke-RestMethod -Method Post -Uri "http://localhost:4566/restapis/cyber01/prod/_user_request_/events" -ContentType "application/json" -Body '{"tipo":"login_falho","origem":"203.0.113.99","usuario":"admin"}'
```

A resposta vem na hora: `recebidos: 1`, com o caminho do arquivo no S3. Repita
o comando três vezes e o incidente **baixo** aparece no painel; mais duas e
ele vira **médio**, com alerta.

Se quiser algo mais confortável de digitar do que essa linha comprida, deixe
o console aberto na segunda janela:

```powershell
.\.venv\Scripts\python.exe tests\console.py
```

Aí é `falha 3` e esperar — o próprio console imprime o incidente quando a
análise responde, e `alvo 203.0.113.99` troca o IP para o que o professor
escolher. Os comandos `1` a `7` do console são os testes do plano (a
numeração não é a das teclas do painel).

Melhor ainda: ofereça a **tela de login**.

> O senhor cadastra um usuário e erra a senha. Eu não toco no teclado.

Aí não há IP escolhido, nem evento montado: é uma tentativa de login que de
fato falhou, e o incidente que aparece na tabela é consequência dela.

Dois pontos para comentar aqui, porque são perguntas prováveis:

* **Por que a resposta é 202 e não 200?** Porque a análise ainda não
  aconteceu. `202 Accepted` quer dizer *recebi e vou analisar*. Se fosse 200,
  estaria mentindo. É esse desacoplamento que deixa o sistema receber uma
  rajada sem cair.
* **Cadê a autenticação?** No LocalStack gratuito o IAM não é aplicado, mas as
  políticas estão escritas, uma por função, com permissão mínima e sem nenhum
  `"Resource": "*"` — estão na pasta `iam/`. Numa AWS de verdade elas valeriam
  como estão.

---

## Perguntas que o professor provavelmente vai fazer

| Pergunta | Resposta curta |
|---|---|
| Por que uma fila entre a ingestão e a análise? | Para a API responder na hora e aguentar rajada. Se a análise cair, os eventos esperam na fila em vez de se perderem. |
| Por que DynamoDB e não um banco relacional? | A chave de acesso é sempre `origem + regra + minuto`, e a escrita é um contador atômico. É exatamente o que uma tabela chave-valor faz melhor. |
| E se dois eventos chegarem ao mesmo tempo? | O contador é atômico (`ADD`), e o alerta sai uma vez só por causa de uma escrita condicional no campo `alertado`. |
| Por que o mesmo evento duas vezes não vira dois registros? | A tabela `EventosProcessados` guarda o `event_id` com escrita condicional. O segundo não entra. |
| Quanto isso custaria na AWS? | Tudo é sob demanda: Lambda por invocação, DynamoDB por requisição, SQS por mensagem. Sem tráfego, custo perto de zero. |
| Isso roda na AWS de verdade? | O código é o mesmo. Mudaria o endereço (sai o `endpoint-url` do LocalStack) e as credenciais. Os scripts de `init/ready.d/` são comandos `aws` normais. |

---

## Se der errado

**O painel está com a luz vermelha.** O LocalStack caiu ou ainda está
subindo. `docker compose ps` mostra. Enquanto isso, **mostre pelo terminal** —
o `curl` de `GET /incidents` prova a mesma coisa sem navegador.

**O login responde, mas nada aparece na tabela.** Olhe a mensagem embaixo
do cartão: se ela disser que o detector não recebeu, o login está de pé e o
CyberSentinel não — e isso é de propósito, a aplicação não para de funcionar
porque o vigia caiu. Veja a luz da barra de cima.

**Disparei e não apareceu nada.** Conte até vinte antes de se preocupar. Se
não vier, quase sempre é uma destas três:

1. a fila ainda está entregando o alto volume (uma mensagem por segundo);
2. os eventos caíram em dois minutos diferentes, por causa da virada;
3. o teste era o `2`, o tráfego normal — que **não gera incidente mesmo**.

**Travou tudo.** Tenha o `docs/painel.gif` aberto numa aba. Não é o ideal, mas
é melhor do que ficar em silêncio, e é honesto: diga que é uma gravação da
mesma coisa que acabou de falhar.

**Plano B inteiro.** Se o Docker não subir na máquina da sala, rode o plano de
testes no seu notebook antes e leve a saída impressa ou numa aba:

```powershell
.\.venv\Scripts\python.exe tests\run_tests.py
```

Ele imprime um quadro com os seis testes, o esperado e o resultado.

---

## Resumo em um cartão

| Quando | O quê | Tecla |
|---|---|---|
| antes | `docker compose up -d`, aquecer, `tests\limpar.py` | |
| 0:30 | alto volume (deixe cozinhando) | `8` |
| 1:00 | tráfego normal — nada acontece | `2` |
| 2:00 | força bruta — baixo, médio, alto na mesma linha | `3` |
| 3:30 | o alto volume aparece sozinho | |
| 4:30 | acesso suspeito | `5` |
| 5:00 | **tela de login ao vivo** → conta comprometida (rede: `4`) | `1` |
| 6:00 | falha na análise → fila de erros | `7` |
| 7:00 | repetição — um registro só | `6` |
| 8:00 | mostrar DynamoDB, S3 e os relatórios | |
