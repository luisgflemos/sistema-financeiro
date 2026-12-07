# Desempenho do Comparativo e do Fluxo de Caixa

O Comparativo usa os relatórios mensais otimizados de 0062. Em 40 mil movimentos sintéticos, a chamada completa de dois períodos foi medida em aproximadamente 431 ms; as respostas de cada lado foram comparadas com as consultas individuais.

O Fluxo foi medido com 40 mil movimentos, 40 padrões/subclassificações e 6 mil títulos sintéticos. A resposta completa anterior levou aproximadamente 4,78 segundos. O perfil localizou mais de 3 milhões de normalizações de mês e varreduras repetidas de movimentos/títulos dentro dos cálculos.

O aprendizado agora agrupa os valores por mês uma única vez e acumula dias de pagamento/dias da semana em uma única passagem. A cobertura de títulos consulta apenas os orçamentos do mesmo mês e natureza, preservando a ordem anterior e o uso do vencimento original para cobertura. O realizado mensal é preparado uma vez por consulta e reutilizado entre projeção original e revisada. Não há cache persistente nem risco de reaproveitar saldos ou decisões antigos.

A leitura para projeção agrupa fatos equivalentes por dia e dimensões, somando valores e conservando a quantidade original de ocorrências. Frequência e mediana do dia de pagamento são ponderadas por essa quantidade, sem converter dias em pagamentos. Os contadores públicos de histórico/treinamento continuam refletindo as ocorrências originais. A leitura usa os mesmos movimentos ativos e a mesma visão de identificações, parcelas, rateios e estornos, porém transfere somente os campos consumidos pelos cálculos. A leitura completa usada pelo chat permanece disponível. O filtro por movimento segue a proteção contra cruzamento global introduzida em 0062.

Verificação diferencial local: 80 bases sintéticas em três cenários produziram exatamente os mesmos aprendizados, projeções e revisões que o código anterior, incluindo ajustes e títulos com datas revisadas. Testes de integração comparam as leituras completa e compacta, organizações e valores rateados. A medição de volume opt-in permanece reproduzível no CI.
