#!/bin/bash
# SQS — a fila que separa quem recebe o evento de quem analisa o evento,
# mais a fila de erros (DLQ) e a fila que recebe cópia dos alertas.
source /etc/localstack/init/ready.d/00-comum.sh

passo "SQS: criando ${FILA_ERROS}, ${FILA_EVENTOS} e ${FILA_ALERTAS}"

# 1) A DLQ primeiro: a fila principal precisa do ARN dela para apontar o redrive.
aws sqs create-queue \
  --queue-name "$FILA_ERROS" \
  --attributes "MessageRetentionPeriod=1209600" \
  >/dev/null

ARN_ERROS="$(arn_fila "$FILA_ERROS")"

# 2) Fila de eventos.
#    maxReceiveCount=3: depois de três tentativas falhas a mensagem vai para a
#    DLQ em vez de girar para sempre (slide 09). O valor de RedrivePolicy é,
#    para a API do SQS, uma string contendo JSON — daí o arquivo abaixo.
cat > /tmp/atributos-fila-eventos.json <<JSON
{
  "VisibilityTimeout": "20",
  "MessageRetentionPeriod": "345600",
  "RedrivePolicy": "{\"deadLetterTargetArn\":\"${ARN_ERROS}\",\"maxReceiveCount\":\"3\"}"
}
JSON

aws sqs create-queue \
  --queue-name "$FILA_EVENTOS" \
  --attributes file:///tmp/atributos-fila-eventos.json \
  >/dev/null

# VisibilityTimeout de 20 s é maior que o timeout da Lambda de análise (15 s):
# sem isso o SQS entregaria a mesma mensagem a uma segunda invocação antes da
# primeira terminar, e a contagem de tentativas ficaria errada.

# 3) Fila de alertas: assina o tópico SNS e guarda o histórico dos alertas,
#    para o alerta não se perder caso ninguém esteja ouvindo na hora.
aws sqs create-queue \
  --queue-name "$FILA_ALERTAS" \
  --attributes "MessageRetentionPeriod=345600" \
  >/dev/null

echo "  $(url_fila "$FILA_EVENTOS")  (redrive -> ${FILA_ERROS}, 3 tentativas)"
echo "  $(url_fila "$FILA_ALERTAS")"
echo "  $(url_fila "$FILA_ERROS")"
