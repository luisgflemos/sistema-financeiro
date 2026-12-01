# Extratos multibanco e mapeamento assistido

O importador identifica layouts conhecidos por adaptador (Santander e Bradesco Net Empresa), sem restringir a conta ao banco 033. Layouts XLSX/CSV diferentes podem ser mapeados pelo operador, com prévia dos dados, intervalo de linhas, ordem cronológica, colunas e conta explícita. O mapeamento é guardado com o arquivo importado; não se altera o original.

Crédito/débito são determinados por colunas separadas, valor com sinal ou coluna C/D. Valores monetários usam Decimal. Linhas inválidas impedem a gravação e são indicadas pelo número original. Totais e saldos de abertura não são lançamentos. O adaptador Bradesco verifica a seção principal, repetições em Últimos Lançamentos e totais; saldos de Invest Fácil são referências de aplicações, não créditos de conta corrente.

A seleção de datas continua anterior à análise de duplicidades. Nenhum reconhecimento é aprovado automaticamente. A ordenação original é preservada com metadado explícito para que o cálculo dos saldos aceite arquivos crescentes e decrescentes. A conta de layouts conhecidos continua validada contra banco, agência e número. Em layout manual, a conta é escolhida e conferida pelo operador; cabeçalhos conhecidos não podem ser burlados pelo mapeamento.

Não se promete leitura automática de qualquer layout de qualquer banco; a alternativa é mapear as colunas XLSX/CSV. Não há importação de dados reais durante os testes ou publicação.
