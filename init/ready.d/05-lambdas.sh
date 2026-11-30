#!/bin/bash
# Lambda — as funcoes do projeto (slide 03), cada uma com o seu papel IAM de
# permissoes minimas (slide 14). Quatro sao o CyberSentinel; a quinta, login,
# e a aplicacao vigiada, e por isso nao enxerga nenhuma tabela do detector.
source /etc/localstack/init/ready.d/00-comum.sh

passo "IAM e Lambda: criando papeis e funcoes"

mkdir -p "$ZIPS" /tmp/iam /tmp/env

CONFIANCA="${PROJETO}/iam/confianca-lambda.json"

# As politicas vem com marcadores (__BUCKET__, __CONTA__ ...) para a permissao
# apontar exatamente para os recursos deste ambiente, e nao para "*".
preparar_politica() {
  local origem="${PROJETO}/iam/politica-$1.json"
  local destino="/tmp/iam/politica-$1.json"
  sed \
    -e "s|__CONTA__|${CONTA}|g" \
    -e "s|__REGIAO__|${REGIAO}|g" \
    -e "s|__BUCKET__|${BUCKET}|g" \
    -e "s|__FILA_EVENTOS__|${FILA_EVENTOS}|g" \
    -e "s|__TOPICO__|${TOPICO}|g" \
    -e "s|__TABELA_INCIDENTES__|${TABELA_INCIDENTES}|g" \
    -e "s|__TABELA_CONTADORES__|${TABELA_CONTADORES}|g" \
    -e "s|__TABELA_PROCESSADOS__|${TABELA_PROCESSADOS}|g" \
    -e "s|__TABELA_USUARIOS__|${TABELA_USUARIOS}|g" \
    "$origem" > "$destino"
  echo "$destino"
}

# handler.py da funcao + comum.py na raiz do zip.
empacotar() {
  local nome="$1"
  python3 - "$nome" <<'PY'
import os, sys, zipfile
nome = sys.argv[1]
base = "/opt/projeto/lambdas"
destino = "/tmp/cybersentinel-zips/%s.zip" % nome
with zipfile.ZipFile(destino, "w", zipfile.ZIP_DEFLATED) as z:
    z.write(os.path.join(base, nome, "handler.py"), "handler.py")
    z.write(os.path.join(base, "comum.py"), "comum.py")
print(destino)
PY
}

criar_funcao() {
  local nome="$1" papel="papel-$1" ambiente="$2" tempo="$3" memoria="$4"

  aws iam create-role \
    --role-name "$papel" \
    --assume-role-policy-document "file://${CONFIANCA}" \
    >/dev/null
  aws iam put-role-policy \
    --role-name "$papel" \
    --policy-name "politica-$1" \
    --policy-document "file://$(preparar_politica "$1")" \
    >/dev/null

  empacotar "$nome" >/dev/null

  aws lambda create-function \
    --function-name "$nome" \
    --runtime python3.11 \
    --handler handler.handler \
    --role "arn:aws:iam::${CONTA}:role/${papel}" \
    --zip-file "fileb://${ZIPS}/${nome}.zip" \
    --timeout "$tempo" \
    --memory-size "$memoria" \
    --environment "file://${ambiente}" \
    >/dev/null

  aws lambda wait function-active-v2 --function-name "$nome"
  echo "  funcao ${nome} ativa (papel ${papel})"
}

# ------------------------------------------------------------------- ambientes
cat > /tmp/env/ingestao.json <<JSON
{"Variables":{"BUCKET":"${BUCKET}","FILA_EVENTOS":"${FILA_EVENTOS}"}}
JSON

cat > /tmp/env/analise.json <<JSON
{"Variables":{
  "TABELA_CONTADORES":"${TABELA_CONTADORES}",
  "TABELA_PROCESSADOS":"${TABELA_PROCESSADOS}",
  "TABELA_INCIDENTES":"${TABELA_INCIDENTES}",
  "TOPICO":"${TOPICO}",
  "ORIGENS_CONHECIDAS":"${ORIGENS_CONHECIDAS}",
  "REGISTRAR_BAIXO":"${REGISTRAR_BAIXO:-1}"
}}
JSON

cat > /tmp/env/notificador.json <<JSON
{"Variables":{"BUCKET":"${BUCKET}"}}
JSON

cat > /tmp/env/consulta.json <<JSON
{"Variables":{"TABELA_INCIDENTES":"${TABELA_INCIDENTES}"}}
JSON

# A funcao de login nao conhece nenhuma tabela do CyberSentinel: ela sabe o
# endereco da API e so. O que ela manda, manda por POST /events, como qualquer
# outro cliente faria.
cat > /tmp/env/login.json <<JSON
{"Variables":{
  "TABELA_USUARIOS":"${TABELA_USUARIOS}",
  "API_ID":"${API_ID}",
  "API_STAGE":"${API_STAGE}"
}}
JSON

# O timeout da analise (15 s) e menor que o VisibilityTimeout da fila (20 s),
# senao a mesma mensagem seria entregue duas vezes em paralelo.
criar_funcao ingestao    /tmp/env/ingestao.json    15 256
criar_funcao analise     /tmp/env/analise.json     15 256
criar_funcao notificador /tmp/env/notificador.json 15 192
criar_funcao consulta    /tmp/env/consulta.json    15 256

# A de login leva mais memoria porque o PBKDF2 da senha e proposital e
# caro: no Lambda, mais memoria tambem significa mais CPU.
criar_funcao login       /tmp/env/login.json       20 512

# ------------------------------------------- fila-eventos -> Lambda de analise
# batchSize=1: uma mensagem por invocacao. Com lote maior, um unico evento com
# defeito faria o lote inteiro falhar e mensagens boas iriam para a fila de
# erros junto com a ruim.
passo "Ligando ${FILA_EVENTOS} a Lambda de analise"
aws lambda create-event-source-mapping \
  --function-name analise \
  --event-source-arn "$(arn_fila "$FILA_EVENTOS")" \
  --batch-size 1 \
  --enabled \
  >/dev/null
echo "  mapeamento criado (batchSize=1)"

# ------------------------------------------------ SNS -> Lambda notificadora
passo "Assinando o topico ${TOPICO} com a Lambda notificadora"
ARN_TOPICO="$(arn_topico "$TOPICO")"

aws lambda add-permission \
  --function-name notificador \
  --statement-id permite-sns \
  --action lambda:InvokeFunction \
  --principal sns.amazonaws.com \
  --source-arn "$ARN_TOPICO" \
  >/dev/null

aws sns subscribe \
  --topic-arn "$ARN_TOPICO" \
  --protocol lambda \
  --notification-endpoint "$(arn_lambda notificador)" \
  >/dev/null

echo "  assinantes de ${TOPICO}: fila ${FILA_ALERTAS} + Lambda notificador"
