#!/bin/bash
# API Gateway — a porta de entrada: POST /events e GET /incidents (slide 05).
source /etc/localstack/init/ready.d/00-comum.sh

passo "API Gateway: publicando /events, /incidents, /register e /login"

# A tag _custom_id_ fixa o id da API. Sem ela o LocalStack sorteia um id novo
# a cada "docker compose up" e a URL do painel mudaria toda vez.
ID_API="$(aws apigateway create-rest-api \
  --name cybersentinel \
  --description "CyberSentinel - deteccao de ameacas" \
  --tags "{\"_custom_id_\":\"${API_ID}\"}" \
  --output text --query id)"

RAIZ="$(aws apigateway get-resources \
  --rest-api-id "$ID_API" \
  --output text --query 'items[?path==`/`].id')"

uri_lambda() {
  echo "arn:aws:apigateway:${REGIAO}:lambda:path/2015-03-31/functions/$(arn_lambda "$1")/invocations"
}

# Uma rota = um recurso + os metodos. Integracao AWS_PROXY: a Lambda recebe o
# pedido inteiro (metodo, cabecalhos, corpo) e devolve a resposta inteira.
criar_rota() {
  local caminho="$1" metodo="$2" funcao="$3"

  local id_recurso
  id_recurso="$(aws apigateway get-resources \
    --rest-api-id "$ID_API" \
    --output text --query "items[?pathPart=='${caminho}'].id")"

  if [ -z "$id_recurso" ]; then
    id_recurso="$(aws apigateway create-resource \
      --rest-api-id "$ID_API" \
      --parent-id "$RAIZ" \
      --path-part "$caminho" \
      --output text --query id)"
  fi

  aws apigateway put-method \
    --rest-api-id "$ID_API" \
    --resource-id "$id_recurso" \
    --http-method "$metodo" \
    --authorization-type NONE \
    >/dev/null

  aws apigateway put-integration \
    --rest-api-id "$ID_API" \
    --resource-id "$id_recurso" \
    --http-method "$metodo" \
    --type AWS_PROXY \
    --integration-http-method POST \
    --uri "$(uri_lambda "$funcao")" \
    >/dev/null

  echo "  ${metodo} /${caminho} -> ${funcao}"
}

criar_rota events    POST    ingestao
criar_rota incidents GET     consulta

# A aplicacao vigiada. Ela nao e parte do detector: entra aqui como mais um
# cliente da API, e avisa o CyberSentinel por POST /events como outro
# qualquer. Trocar esta tela por um sistema de verdade nao mexeria em nada
# do que esta acima.
criar_rota register  POST    login
criar_rota login     POST    login

# O painel roda em outra porta (8080), entao o navegador faz a chamada de
# verificacao (OPTIONS) antes do POST. As proprias Lambdas respondem a ela
# com os cabecalhos de CORS.
criar_rota events    OPTIONS ingestao
criar_rota incidents OPTIONS consulta
criar_rota register  OPTIONS login
criar_rota login     OPTIONS login

# Permissao para a API invocar as funcoes.
for f in ingestao consulta login; do
  aws lambda add-permission \
    --function-name "$f" \
    --statement-id permite-apigateway \
    --action lambda:InvokeFunction \
    --principal apigateway.amazonaws.com \
    --source-arn "arn:aws:execute-api:${REGIAO}:${CONTA}:${ID_API}/*/*" \
    >/dev/null
done

aws apigateway create-deployment \
  --rest-api-id "$ID_API" \
  --stage-name "$API_STAGE" \
  >/dev/null

BASE="${ENDPOINT}/restapis/${ID_API}/${API_STAGE}/_user_request_"

echo ""
echo "=============================================================="
echo " CyberSentinel pronto."
echo ""
echo "   Painel:     http://localhost:8080"
echo "   API base:   ${BASE}"
echo "   Enviar:     POST ${BASE}/events"
echo "   Consultar:  GET  ${BASE}/incidents"
echo "   Cadastrar:  POST ${BASE}/register"
echo "   Entrar:     POST ${BASE}/login"
echo "=============================================================="
