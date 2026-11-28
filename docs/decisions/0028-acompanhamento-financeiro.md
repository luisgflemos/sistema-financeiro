# Acompanhamento financeiro realizado

Em Gerencial, uma matriz mensal apresenta Classificação > Subclassificação > Centro de Custos, sem previsões ou cenários. Usa somente movimentos bancários ativos com identificação vigente NORMAL e classificação/subclassificação, incluindo a carga histórica. Centros ausentes aparecem explicitamente como Sem centro de custos. Não altera dados.
Transferências próprias e Processos Automáticos ficam fora dos totais. Pendências no período e conta aparecem separadas, antes dos filtros de dimensão e natureza, sem atribuição presumida.
Sinais financeiros seguem o padrão global. SQL NUMERIC/Decimal e inteiros em centavos no navegador preservam a precisão. Totais de níveis não são somados novamente aos filhos.
Filtros pesquisáveis: conta BRL, centro de custos, classificação, subclassificação dependente e datas. O período inicial abrange todo o histórico disponível até o último movimento importado, limitado a hoje. Datas podem ser ajustadas para qualquer período histórico (até vinte anos por consulta). Marcação Parcial indica recortes incompletos dos meses ou ausência de posição até o fim do mês, sem afirmar completude dos extratos.
As células e totais permitem abrir os movimentos de origem, com arquivo/linha e paginação de cem registros. Consulta e detalhe usam a mesma identificação vigente, filtros e exclusões, isolados por organização e em leitura consistente. A tabela mantém cabeçalho e identificação das linhas fixos; expansão longa é exibida em blocos sem truncar totais.

Os cenários do Fluxo de Caixa são exibidos como Realista (base), Pessimista (conservative) e Otimista (optimistic). Identificadores, premissas e intervenções salvas são preservados.
