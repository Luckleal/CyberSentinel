/* O narrador conta, em português simples, o que está acontecendo agora. Também
 * tem as fichas de cada peça do mapa. */
window.CS = window.CS || {};

CS.narrador = (function () {
  "use strict";

  var COR = { verde: "#2fd675", ambar: "#e6aa3c", vermelho: "#f0654f", azul: "#5b9bf0" };

  // Um quadro por tipo de acontecimento. Quanto maior o peso, mais importante.
  var FATOS = {
    cadastro: { peso: 3, rotulo: "Aplicação vigiada", cor: "azul", titulo: "Usuário cadastrado", texto: "No DynamoDB fica só o resultado do PBKDF2 com um sal. De lá não se volta para a senha.", conceito: "Senha protegida" },
    senhaErrada: { peso: 2, rotulo: "Aplicação vigiada", cor: "ambar", titulo: "A senha não confere", texto: "O login responde 401 e avisa o detector: tipo, origem e usuário. A senha não vai junto.", conceito: "Orientação a eventos" },
    entrou: { peso: 4, rotulo: "Aplicação vigiada", cor: "verde", titulo: "Login aceito", texto: "A senha confere e sai um login_ok. Depois de muitos erros, o detector entende como invasão.", conceito: "Aplicação vigiada" },
    entrada: { peso: 1, passo: "2", cor: "verde", titulo: "A ingestão recebeu", texto: "Guardou o evento no S3, colocou na fila e já respondeu “recebido”. Ela não espera a análise.", conceito: "Desacoplamento" },
    analise: { peso: 1, passo: "4", cor: "verde", titulo: "A análise pegou da fila", texto: "A Lambda confere o ID do evento, soma o contador do minuto daquela origem e compara com os limites.", conceito: "Orientação a eventos" },
    relatorio: { peso: 2, passo: "5", cor: "azul", titulo: "Relatório guardado", texto: "A Lambda notificadora recebeu o aviso e salvou o relatório no S3.", conceito: "Armazenamento de objetos" },
    incidente: { peso: 3, passo: "5", cor: "ambar", titulo: "Risco encontrado", texto: "A contagem passou do limite. Um incidente foi gravado no DynamoDB.", conceito: "DynamoDB" },
    repetido: { peso: 4, passo: "4", cor: "azul", titulo: "Evento repetido, ignorado", texto: "Esse ID já tinha sido processado. Ele não conta de novo e não gera outro alerta.", conceito: "Idempotência" },
    falha: { peso: 4, passo: "4", cor: "vermelho", titulo: "A análise falhou", texto: "O evento está com defeito. A mensagem volta para a fila e será tentada de novo em 20 segundos.", conceito: "Tolerância a falhas" },
    elevado: { peso: 4, passo: "5", cor: "vermelho", titulo: "O risco subiu", texto: "O mesmo incidente subiu de nível. Não é criado um segundo registro.", conceito: "Um registro por incidente" },
    alerta: { peso: 5, passo: "5", cor: "vermelho", titulo: "Alerta enviado", texto: "A análise publicou no SNS. Cada assinante recebe a sua cópia: a fila de alertas e a Lambda notificadora.", conceito: "Publicar e assinar" },
    dlq: { peso: 6, passo: "!", cor: "vermelho", titulo: "Foi para a fila de erros", texto: "Depois de 3 falhas a mensagem é separada na fila de erros. Nada se perde e dá para examinar depois.", conceito: "Dead Letter Queue" }
  };

  var travadoAte = 0;
  var pesoAtual = 0;
  var atual = "";

  function $(id) { return document.getElementById(id); }

  function quadro(prefixo, f, detalhe) {
    var caixa = $(prefixo + "-passo").parentNode;
    caixa.style.setProperty("--cor", COR[f.cor] || COR.verde);
    $(prefixo + "-passo").textContent = f.passo ? (f.passo === "!" ? "Fora do caminho normal" : "Passo " + f.passo + " de 6") : (f.rotulo || "");
    $(prefixo + "-titulo").textContent = f.titulo;
    $(prefixo + "-texto").textContent = f.texto + (detalhe ? " " + detalhe : "");
    $(prefixo + "-passo").hidden = !(f.passo || f.rotulo);
    var c = $(prefixo + "-conceito");
    c.hidden = !f.conceito;
    c.textContent = f.conceito || "";
    caixa.classList.remove("troca"); void caixa.offsetWidth; caixa.classList.add("troca");
  }

  /* Mostra um acontecimento. O quadro fica tempo suficiente para ser lido; só
     um fato mais importante o troca antes. */
  function contar(tipo, detalhe) {
    var f = FATOS[tipo];
    if (!f) return;
    var agora = Date.now();
    // Nova tentativa do mesmo erro: atualiza o número sem trocar de quadro.
    if (tipo === atual && tipo === "falha") quadro("agora", f, detalhe);
    if (tipo !== atual && (agora > travadoAte || f.peso > pesoAtual)) {
      atual = tipo;
      pesoAtual = f.peso;
      travadoAte = agora + (f.peso > 1 ? 4500 : 2200);
      quadro("agora", f, tipo === "falha" ? detalhe : "");
    }
  }

  /* Abertura e resultado de um teste: seguram o quadro por um tempo. */
  function fixar(f, ms) {
    atual = "";
    pesoAtual = 10;
    travadoAte = Date.now() + ms;
    quadro("agora", f);
  }

  function liberar() { travadoAte = 0; atual = ""; }

  var FICHAS = {
    login: ["Lambda de login", "A aplicação vigiada: um cadastro e login comuns, com tabela própria.", "POST /register e POST /login. Ela não detecta nada: a cada tentativa manda um evento pela mesma API que qualquer cliente usaria. A origem é o endereço que o API Gateway enxergou (no Docker, um endereço interno).", "Produtor de eventos e senha protegida por PBKDF2"],
    painel: ["Painel", "Um site servido pelo Nginx.", "Envia os eventos de teste pela API e mostra os incidentes. Ele não decide nada: quem decide é a análise.", "Cliente da API"],
    api: ["API Gateway", "A porta de entrada HTTP da nuvem.", "POST /events recebe os eventos. GET /incidents devolve a lista para o painel.", "API REST, porque a HTTP API é paga no LocalStack"],
    ingestao: ["Lambda de ingestão", "Uma função: código que só roda quando é chamado.", "Guarda o evento original no S3, coloca na fila e responde 202 (aceito) na hora.", "Serverless e desacoplamento"],
    s3: ["S3", "Armazenamento de arquivos (objetos).", "Guarda cada evento como chegou, em eventos/, e cada alerta, em relatorios/. O bucket é privado e criptografado.", "Armazenamento de objetos"],
    fila: ["SQS fila-eventos", "Uma fila: cada mensagem é lida por um consumidor.", "Segura os eventos até a análise estar livre. Se chegar muita coisa, a fila cresce e o sistema não cai.", "Desacoplamento e elasticidade"],
    analise: ["Lambda de análise", "A parte que decide.", "Confere o evento, ignora repetidos, soma o contador do minuto, aplica as 4 regras e, se houver risco, grava e alerta.", "Idempotência e orientação a eventos"],
    erros: ["Fila de erros (DLQ)", "Para onde vai o que não pôde ser processado.", "Depois de 3 tentativas com falha, a mensagem fica aqui, intacta, para ser examinada.", "Tolerância a falhas"],
    dynamo: ["DynamoDB", "Banco de dados NoSQL de chave e valor.", "Contadores (quantos por origem em cada minuto), EventosProcessados (IDs já vistos) e Incidentes (o histórico). A quarta tabela, Usuarios, é da tela de login.", "Gravação atômica e pagamento por uso"],
    sns: ["SNS alertas", "Um tópico: publica uma vez, todos os assinantes recebem.", "A análise publica o alerta, no máximo um por incidente.", "Publicar e assinar"],
    alertas: ["SQS fila-alertas", "O primeiro assinante do tópico.", "Guarda uma cópia de cada alerta.", "Desacoplamento"],
    notificador: ["Lambda notificadora", "O segundo assinante do tópico.", "Registra o alerta e salva o relatório no S3. Para avisar mais alguém, basta mais um assinante.", "Orientação a eventos"],
    consulta: ["Lambda de consulta", "A função que responde ao painel.", "Lê os incidentes mais recentes pelo índice por_data, sem varrer a tabela inteira.", "Menor privilégio: só pode ler"]
  };

  return { contar: contar, fixar: fixar, liberar: liberar, quadro: quadro, fichas: FICHAS };
})();
