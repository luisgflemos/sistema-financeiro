# DRE gerencial configurável

O usuário organiza Ano/Mês, Classificação/Subclassificação e Centro de Custos nas linhas, colunas e filtros. Arrastar uma classificação mantém suas subclasses expansíveis. Linhas e colunas de totalização têm nome e componentes explícitos, incluindo totalizadores anteriores. A medida é sempre a soma assinada dos valores realizados identificados, usando a parcela gerencial distribuída quando existir, excluindo neutros e sem incluir previsões.

Totalizações são uniões das transações selecionadas pelos componentes: uma transação nunca é contada novamente por estar também em um subtotal anterior. Dependências só podem apontar para itens anteriores do mesmo eixo, impedindo ciclos. As interseções dos dois eixos calculam cada célula. Uma coluna percentual referencia uma coluna de valores e um totalizador de linha que representa 100%; base zero produz valor indisponível, nunca zero artificial. A composição e a base ficam visíveis na interface.

Modelos são nomeados, salvos por organização, versionados e auditados, com controle de concorrência e idempotência. O relatório pode ser ajustado sem gravar. Salvar exige configuração válida; mudanças de disposição não alteram classificações, alocações ou dados bancários.
