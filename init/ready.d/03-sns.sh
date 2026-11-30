#!/bin/bash
# SNS — um tópico, vários interessados. Quem publica o alerta não sabe nem
# precisa saber quem vai recebê-lo (slide 10).
source /etc/localstack/init/ready.d/00-comum.sh

passo "SNS: criando o tópico ${TOPICO}"

ARN_TOPICO="$(aws sns create-topic --name "$TOPICO" --output text --query TopicArn)"
ARN_FILA_ALERTAS="$(arn_fila "$FILA_ALERTAS")"
URL_FILA_ALERTAS="$(url_fila "$FILA_ALERTAS")"

# Assinante 1: a fila de alertas, para o alerta ficar guardado mesmo que
# ninguém esteja ouvindo no momento.
# RawMessageDelivery=true: a fila recebe o JSON do alerta, não o envelope do SNS.
aws sns subscribe \
  --topic-arn "$ARN_TOPICO" \
  --protocol sqs \
  --notification-endpoint "$ARN_FILA_ALERTAS" \
  --attributes RawMessageDelivery=true \
  >/dev/null

# Permissão na fila para o tópico poder entregar. Na AWS de verdade isso é
# obrigatório; aqui fica registrado porque é parte da arquitetura (slide 13).
cat > /tmp/politica-fila-alertas.json <<JSON
{
  "Policy": "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Sid\":\"permite-sns\",\"Effect\":\"Allow\",\"Principal\":{\"Service\":\"sns.amazonaws.com\"},\"Action\":\"sqs:SendMessage\",\"Resource\":\"${ARN_FILA_ALERTAS}\",\"Condition\":{\"ArnEquals\":{\"aws:SourceArn\":\"${ARN_TOPICO}\"}}}]}"
}
JSON

aws sqs set-queue-attributes \
  --queue-url "$URL_FILA_ALERTAS" \
  --attributes file:///tmp/politica-fila-alertas.json \
  >/dev/null

# Assinante 2 (a Lambda notificadora) entra em 05-lambdas.sh, porque a função
# ainda não existe neste ponto.

echo "  tópico:   ${ARN_TOPICO}"
echo "  assinante: fila ${FILA_ALERTAS}"
