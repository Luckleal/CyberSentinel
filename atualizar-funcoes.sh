#!/bin/bash
# Atualiza o codigo das Lambdas sem derrubar o ambiente.
#
# Durante o desenvolvimento, isto economiza o tempo de subir tudo de novo.
# "docker compose restart localstack" tambem funciona e refaz os recursos
# inteiros a partir de init/ready.d, mas leva bem mais tempo.
#
#   ./atualizar-funcoes.sh              todas as funcoes
#   ./atualizar-funcoes.sh analise      so uma
set -euo pipefail

CONTAINER=cybersentinel-localstack
FUNCOES=("$@")
if [ ${#FUNCOES[@]} -eq 0 ]; then
  FUNCOES=(ingestao analise notificador consulta)
fi

for f in "${FUNCOES[@]}"; do
  docker exec "$CONTAINER" bash -c "
    set -e
    mkdir -p /tmp/cybersentinel-zips
    python3 - <<'PY'
import os, zipfile
nome = '$f'
base = '/opt/projeto/lambdas'
with zipfile.ZipFile('/tmp/cybersentinel-zips/%s.zip' % nome, 'w', zipfile.ZIP_DEFLATED) as z:
    z.write(os.path.join(base, nome, 'handler.py'), 'handler.py')
    z.write(os.path.join(base, 'comum.py'), 'comum.py')
PY
    aws --endpoint-url=http://localhost:4566 lambda update-function-code \
      --function-name '$f' \
      --zip-file 'fileb:///tmp/cybersentinel-zips/$f.zip' >/dev/null
    aws --endpoint-url=http://localhost:4566 lambda wait function-updated-v2 \
      --function-name '$f'
  "
  echo "  $f atualizada"
done
