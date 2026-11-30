#!/bin/bash
# S3 — bucket onde cada evento bruto é guardado antes de qualquer análise.
source /etc/localstack/init/ready.d/00-comum.sh

passo "S3: criando o bucket ${BUCKET}"

aws s3api create-bucket --bucket "$BUCKET" >/dev/null

# Bucket privado: nada de acesso público (slide 13).
aws s3api put-public-access-block \
  --bucket "$BUCKET" \
  --public-access-block-configuration \
  "BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true" \
  >/dev/null

# Criptografia em repouso, ligada por padrão.
aws s3api put-bucket-encryption \
  --bucket "$BUCKET" \
  --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}' \
  >/dev/null

# Versionamento: um evento gravado nunca é sobrescrito em silêncio.
aws s3api put-bucket-versioning \
  --bucket "$BUCKET" \
  --versioning-configuration Status=Enabled \
  >/dev/null

echo "  bucket ${BUCKET} pronto (privado, criptografado, versionado)"
