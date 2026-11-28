# Sugestões Analíticas e Sintéticas — 28/11/2026

Analítico preserva mês, classificação/subclassificação, conta e centro de custos. Sintético soma, em Decimal, os mesmos grupos por mês, classificação, subclassificação e natureza financeira, respeitando os filtros. Não retreina o modelo nem altera totais da projeção. Confiança alta somente quando todos os componentes têm confiança alta. Estados mistos são explícitos.

Os botões têm tooltip e nome acessível explicando a diferença. Há uma única ação Revisar Projeção, com SlidersHorizontal, além de conversar, desconsiderar/restaurar e criar lançamento.

Revisão sintética usa todas as chaves componentes e permite orçamento mensal TOTAL, abatendo realizado e cadastro uma única vez. Percentual total usa arredondamento exato no agregado. Alteração analítica continua permitindo valor por grupo; a modalidade é explícita na prévia. Criar a partir da sugestão sintética gera uma única previsão ou série sem atribuir conta ou centro arbitrariamente. A revisão é validada por todas as revisões componentes; idempotência e auditoria permanecem. Compromisso sem dimensões só cobre a previsão consolidada, como já aprovado.
