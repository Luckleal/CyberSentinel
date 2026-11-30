/* Leitura do LocalStack para o painel enxergar o que acontece.
 *
 * Só consulta: registros das Lambdas (CloudWatch Logs), filas (SQS), objetos
 * (S3) e tabelas (DynamoDB). Os pedidos passam por /aws/, que o Nginx repassa
 * ao LocalStack. As credenciais são as de teste (test / test).
 */
window.CS = window.CS || {};

CS.aws = (function () {
  "use strict";

  var BASE = "/aws/";
  var CONTA = "http://localhost:4566/000000000000/";
  var BUCKET = "cybersentinel-eventos";

  // O LocalStack não confere a assinatura; usa o cabeçalho só para saber qual
  // serviço está sendo chamado.
  function autorizacao(servico) {
    var dia = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    return "AWS4-HMAC-SHA256 Credential=test/" + dia + "/us-east-1/" + servico +
      "/aws4_request, SignedHeaders=host, Signature=painel";
  }

  function pedir(servico, caminho, opcoes) {
    opcoes = opcoes || {};
    opcoes.headers = opcoes.headers || {};
    opcoes.headers.Authorization = autorizacao(servico);
    return fetch(BASE + caminho, opcoes).then(function (r) {
      if (!r.ok) throw new Error(servico + " respondeu " + r.status);
      return r;
    });
  }

  function json(servico, alvo, versao, corpo) {
    return pedir(servico, "", {
      method: "POST",
      headers: {
        "X-Amz-Target": alvo,
        "Content-Type": "application/x-amz-json-" + versao
      },
      body: JSON.stringify(corpo)
    }).then(function (r) { return r.json(); });
  }

  /* Linhas novas dos registros de uma Lambda desde um instante. */
  function registros(funcao, desde) {
    var todos = [];
    function pagina(token, n) {
      var corpo = { logGroupName: "/aws/lambda/" + funcao, startTime: desde, limit: 1000 };
      if (token) corpo.nextToken = token;
      return json("logs", "Logs_20140328.FilterLogEvents", "1.1", corpo).then(function (d) {
        todos = todos.concat(d.events || []);
        return d.nextToken && n < 5 ? pagina(d.nextToken, n + 1) : todos;
      });
    }
    // Antes da primeira execução o grupo de registros ainda não existe.
    return pagina(null, 0).catch(function () { return todos; });
  }

  function fila(nome) {
    return json("sqs", "AmazonSQS.GetQueueAttributes", "1.0", {
      QueueUrl: CONTA + nome,
      AttributeNames: ["ApproximateNumberOfMessages", "ApproximateNumberOfMessagesNotVisible"]
    }).then(function (d) {
      var a = d.Attributes || {};
      return {
        esperando: +a.ApproximateNumberOfMessages || 0,
        emUso: +a.ApproximateNumberOfMessagesNotVisible || 0
      };
    });
  }

  function listar(prefixo) {
    var chaves = [];
    function pagina(token, n) {
      var q = BUCKET + "?list-type=2&prefix=" + encodeURIComponent(prefixo);
      if (token) q += "&continuation-token=" + encodeURIComponent(token);
      return pedir("s3", q).then(function (r) { return r.text(); }).then(function (xml) {
        var doc = new DOMParser().parseFromString(xml, "application/xml");
        Array.prototype.forEach.call(doc.getElementsByTagName("Contents"), function (c) {
          chaves.push({
            chave: c.getElementsByTagName("Key")[0].textContent,
            quando: c.getElementsByTagName("LastModified")[0].textContent
          });
        });
        var prox = doc.getElementsByTagName("NextContinuationToken")[0];
        return prox && n < 10 ? pagina(prox.textContent, n + 1) : chaves;
      });
    }
    return pagina(null, 0);
  }

  function objeto(chave) {
    return pedir("s3", BUCKET + "/" + chave).then(function (r) { return r.text(); });
  }

  // {"total":{"N":"10"}} -> {total: 10}
  function simples(item) {
    var o = {};
    Object.keys(item).forEach(function (k) {
      var v = item[k];
      o[k] = "N" in v ? +v.N : ("S" in v ? v.S : ("BOOL" in v ? v.BOOL : v));
    });
    return o;
  }

  /* Um Scan devolve no máximo uma página; segue até o fim da tabela. */
  function varrer(corpo, juntar) {
    return json("dynamodb", "DynamoDB_20120810.Scan", "1.0", corpo).then(function (d) {
      juntar(d);
      if (!d.LastEvaluatedKey) return;
      corpo.ExclusiveStartKey = d.LastEvaluatedKey;
      return varrer(corpo, juntar);
    });
  }

  function tabela(nome) {
    var itens = [];
    return varrer({ TableName: nome }, function (d) { itens = itens.concat((d.Items || []).map(simples)); })
      .then(function () { return itens; });
  }

  function contagem(nome) {
    var total = 0;
    return varrer({ TableName: nome, Select: "COUNT" }, function (d) { total += d.Count || 0; })
      .then(function () { return total; });
  }

  return {
    registros: registros, fila: fila, listar: listar, objeto: objeto,
    tabela: tabela, contagem: contagem, bucket: BUCKET
  };
})();
