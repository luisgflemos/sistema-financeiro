# Distribuição de recebimentos e baixas múltiplas

Um único fato bancário pode identificar parcelas de diferentes clientes e centros de custos, com ou sem título previsto. A soma dos valores efetivamente recebidos nas parcelas deve corresponder exatamente ao valor imutável do extrato. Não há restrição por forma de pagamento ou cliente comum.

Cada parcela preserva classificação, subclassificação, centro de custos, cliente opcional, dinheiro recebido e ajustes comerciais. Títulos mantêm seus dados originais; a baixa registra um snapshot da revisão. Principal liquidado = recebido + desconto − acréscimo. Saldo remanescente fica em aberto, salvo quitação explicitamente compatível com o principal total. Ajustes exigem confirmação.

A conferência é somente leitura. A confirmação é transacional, idempotente, isolada por organização e verifica versões do movimento e dos títulos. Não altera lançamentos bancários nem cria títulos implicitamente. Desvincular estorna todas as baixas do movimento, mantendo a distribuição gerencial do dinheiro já recebido, tal como a identificação é preservada na desvinculação individual.

Identificações seguem versionadas; parcelas antigas são imutáveis. Acompanhamento financeiro e aprendizado/projeção leem uma visão gerencial das parcelas da versão vigente, substituindo o valor integral do movimento por cada valor alocado. O extrato bancário continua exibindo uma única linha e seu valor original. Filtros de histórico encontram qualquer cliente/centro presente nas parcelas.

Testes sintéticos cobrem conferência sem gravação, lote misto, dois títulos, parcial, desconto/acréscimo, diferença de centavo, concorrência, repetição, isolamento, estorno e agregação sem multiplicação. Teste de navegador cobre o fluxo completo e telas de computador/celular.
