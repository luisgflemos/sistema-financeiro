# Comparação de períodos realizados

Acompanhamento Financeiro oferece visão mensal e comparação opcional, com a mesma hierarquia e filtros. Os dois relatórios são lidos em uma única transação REPEATABLE READ. Não há criação ou alteração de movimentos.

Intervalos devem ser anteriores a hoje, sem sobreposição, e equivalentes: mesmo número de meses completos, mesmo intervalo de calendário em anos diferentes (incluindo YTD com ano bissexto), ou mesma quantidade de dias. Mês e trimestre parciais nos atalhos usam o mesmo tempo transcorrido. Intervalos personalizados exigem confirmação. Se o fim ultrapassar o último movimento importado, os dois intervalos são ajustados e apresentados novamente para conferência antes da aplicação. A última data importada é uma referência de cobertura, não prova de completude dos extratos.

Grupos presentes em apenas um período permanecem visíveis. Variação nominal é analisado menos comparação, mantendo receitas positivas e despesas negativas. Percentual divide a diferença pelo módulo da base; para linhas exclusivamente de despesa o sinal é invertido para indicar aumento/redução do gasto. Verde indica melhora do resultado e vermelho piora. Base zerada com valor atual aparece Sem base; ambos zerados não têm percentual. Cálculos e arredondamento de apresentação usam BigInt, sem ponto flutuante financeiro. Totais e subtotais recalculam o percentual pelas respectivas bases, sem somar percentuais.

Os valores realizados de cada período abrem a composição com as mesmas dimensões, busca e datas. Pendências não integram o resultado e são informadas separadamente por período. Processos Automáticos e transferências próprias seguem excluídos.
