# Desempenho do Acompanhamento Financeiro

O diagnóstico com 40 mil movimentos sintéticos reproduziu uma consulta mensal de aproximadamente 5,5 segundos. O plano do PostgreSQL cruzava as identificações do histórico inteiro com os movimentos selecionados, descartando mais de 68 milhões de combinações. O custo crescia com o produto do tamanho do histórico e do período consultado.

O relatório e seus detalhes passam a consultar a visão gerencial por movimento, com uma subconsulta lateral correlacionada e OFFSET 0 como barreira de otimização. A visão original, a identificação mais recente, as distribuições de recebimentos e os snapshots/estornos de rateio continuam sendo a fonte dos valores. A barreira evita a transformação para um cruzamento global; não altera o cálculo financeiro.

As datas mínima/máxima vêm diretamente dos movimentos bancários ativos, sem expandir distribuições. Essa consulta só necessita das datas; múltiplas parcelas nunca alteram mínimo/máximo. Os catálogos do relatório carregam apenas as dimensões utilizadas na tela, excluindo a lista de clientes e duas leituras redundantes de cadastros.

O diagnóstico opt-in FINARE_PERF usa EXPLAIN ANALYZE em uma base descartável, compara valores das consultas anterior e otimizada, mede endpoints e exige redução de pelo menos cinco vezes na consulta mensal. A suíte funcional cobre isolamento de organização, filtros, parcelas, rateios e estornos. Nenhum dado financeiro real é usado ou modificado.
