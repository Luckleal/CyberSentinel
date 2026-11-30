#!/bin/bash
# Definições compartilhadas pelos demais scripts de init.
# Este arquivo é apenas lido ("source"), não cria nada sozinho.

set -euo pipefail

export AWS_ACCESS_KEY_ID="${AWS_ACCESS_KEY_ID:-test}"
export AWS_SECRET_ACCESS_KEY="${AWS_SECRET_ACCESS_KEY:-test}"
export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-us-east-1}"

# Todo comando aws leva o endereço do LocalStack, como na aula.
ENDPOINT="http://localhost:4566"
if command -v aws >/dev/null 2>&1; then
  aws() { command aws --endpoint-url="$ENDPOINT" "$@"; }
elif command -v awslocal >/dev/null 2>&1; then
  aws() { command awslocal "$@"; }
else
  echo "[CyberSentinel] nem aws nem awslocal existem na imagem" >&2
  exit 1
fi

CONTA="000000000000"
REGIAO="$AWS_DEFAULT_REGION"

BUCKET="${BUCKET:-cybersentinel-eventos}"
FILA_EVENTOS="${FILA_EVENTOS:-fila-eventos}"
FILA_ALERTAS="${FILA_ALERTAS:-fila-alertas}"
FILA_ERROS="${FILA_ERROS:-fila-erros}"
TOPICO="${TOPICO:-alertas}"
TABELA_INCIDENTES="${TABELA_INCIDENTES:-Incidentes}"
TABELA_CONTADORES="${TABELA_CONTADORES:-Contadores}"
TABELA_PROCESSADOS="${TABELA_PROCESSADOS:-EventosProcessados}"
TABELA_USUARIOS="${TABELA_USUARIOS:-Usuarios}"
ORIGENS_CONHECIDAS="${ORIGENS_CONHECIDAS:-}"
API_ID="${API_ID:-cyber01}"
API_STAGE="${API_STAGE:-prod}"

PROJETO="/opt/projeto"
ZIPS="/tmp/cybersentinel-zips"

arn_fila() { echo "arn:aws:sqs:${REGIAO}:${CONTA}:$1"; }
url_fila() { echo "${ENDPOINT}/${CONTA}/$1"; }
arn_topico() { echo "arn:aws:sns:${REGIAO}:${CONTA}:$1"; }
arn_lambda() { echo "arn:aws:lambda:${REGIAO}:${CONTA}:function:$1"; }

passo() { echo ""; echo "[CyberSentinel] $*"; }
