#!/bin/bash
# DynamoDB — banco NoSQL, de chave e valor, para gravar e ler por chave em
# tempo de milissegundos (slide 06).
source /etc/localstack/init/ready.d/00-comum.sh

passo "DynamoDB: criando ${TABELA_INCIDENTES}, ${TABELA_CONTADORES}, ${TABELA_PROCESSADOS} e ${TABELA_USUARIOS}"

# ---------------------------------------------------------------- Incidentes
# Chave: origem#regra#minuto.
# A mesma origem violando a mesma regra no mesmo minuto é UM incidente, que
# pode ter o nível elevado de médio para alto conforme a contagem cresce.
# Por isso o nível NÃO entra na chave: se entrasse, uma origem que passa de 5
# para 10 senhas erradas geraria dois incidentes e dois alertas, e o slide 15
# diz que 10 senhas erradas resultam em um incidente alto e um alerta.
#
# Índice por_data: o painel precisa dos incidentes mais recentes em ordem.
# Sem índice, só restaria varrer a tabela inteira (scan). Com ele, é uma
# consulta por chave: partição fixa "TODOS", ordenada por criado_em.
aws dynamodb create-table \
  --table-name "$TABELA_INCIDENTES" \
  --attribute-definitions \
      AttributeName=incidente_id,AttributeType=S \
      AttributeName=particao,AttributeType=S \
      AttributeName=criado_em,AttributeType=S \
  --key-schema AttributeName=incidente_id,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST \
  --global-secondary-indexes '[{
      "IndexName": "por_data",
      "KeySchema": [
        {"AttributeName":"particao","KeyType":"HASH"},
        {"AttributeName":"criado_em","KeyType":"RANGE"}
      ],
      "Projection": {"ProjectionType":"ALL"}
    }]' \
  >/dev/null

# ---------------------------------------------------------------- Contadores
# Chave: origem#regra#minuto. O atributo "total" é somado de forma atômica
# (ADD), então duas invocações simultâneas nunca perdem uma contagem.
aws dynamodb create-table \
  --table-name "$TABELA_CONTADORES" \
  --attribute-definitions AttributeName=chave,AttributeType=S \
  --key-schema AttributeName=chave,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST \
  >/dev/null

# ----------------------------------------------------------- EventosProcessados
# Chave: o id do evento. É o que garante a idempotência: se a mesma mensagem
# chegar duas vezes, a segunda gravação é recusada e o evento não é contado
# de novo (slide 12).
aws dynamodb create-table \
  --table-name "$TABELA_PROCESSADOS" \
  --attribute-definitions AttributeName=event_id,AttributeType=S \
  --key-schema AttributeName=event_id,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST \
  >/dev/null

# ------------------------------------------------------------------ Usuarios
# Os usuários da tela de login — a aplicação que o CyberSentinel vigia.
# Chave: o nome do usuário. O campo "senha" NÃO guarda a senha: guarda o
# PBKDF2 dela com um sal aleatório, de onde não se volta ao original.
# Sem TTL: usuário cadastrado fica até o ambiente ser derrubado.
aws dynamodb create-table \
  --table-name "$TABELA_USUARIOS" \
  --attribute-definitions AttributeName=usuario,AttributeType=S \
  --key-schema AttributeName=usuario,KeyType=HASH \
  --billing-mode PAY_PER_REQUEST \
  >/dev/null

for t in "$TABELA_INCIDENTES" "$TABELA_CONTADORES" "$TABELA_PROCESSADOS" \
         "$TABELA_USUARIOS"; do
  aws dynamodb wait table-exists --table-name "$t"
done

# Expiração automática. Contador e marca de idempotência só interessam na
# janela de um minuto; depois o próprio DynamoDB apaga, sem código nem custo.
for t in "$TABELA_CONTADORES" "$TABELA_PROCESSADOS"; do
  aws dynamodb update-time-to-live \
    --table-name "$t" \
    --time-to-live-specification "Enabled=true,AttributeName=expira_em" \
    >/dev/null
done

echo "  ${TABELA_INCIDENTES}  (chave incidente_id, índice por_data)"
echo "  ${TABELA_CONTADORES}   (chave chave, soma atômica, TTL)"
echo "  ${TABELA_PROCESSADOS}  (chave event_id, idempotência, TTL)"
echo "  ${TABELA_USUARIOS}       (chave usuario, senha protegida por PBKDF2)"
