# Critérios de Rateio

O operador escolhe livremente o centro de custos de origem, a classificação inteira ou uma subclassificação, os centros de destino e o método. Nenhum nome de centro é reservado. Cada classificação/subclassificação da mesma origem admite somente um critério ativo. Classificação inteira e suas subclasses se sobrepõem; a tela identifica e bloqueia escopos já definidos, inclusive na seleção em lote. A edição desconsidera o próprio critério; desativá-lo libera seu escopo. O servidor valida novamente sob bloqueio da organização. O desempate legado permanece apenas para leitura de configurações antigas.

Métodos: divisão igual; percentuais personalizados que fecham 100%, com explicação; ou base histórica móvel de 1, 3, 6, 9 ou 12 meses completos anteriores ao mês do movimento. A base pode ser receitas totais, despesas totais ou classificações/subclassificações selecionadas. São usados valores realizados absolutos por centro de destino, antes de outros rateios; movimentos neutros e não identificados não participam. Base zerada não recebe divisão presumida: fica pendente de decisão do operador.

As aplicações guardam versão da regra, período da base, valores, percentuais e distribuição em centavos. Alterar ou desativar uma regra não modifica aplicações anteriores. O histórico é aplicado por simulação e confirmação explícita, com detecção de alterações concorrentes. Reaplicar exige escolha explícita. A reversão é um registro adicional; nunca apaga o histórico.

Confirmações futuras de identificação podem aplicar a regra cadastrada. Isso não aprova sugestões da IA e não altera o fato bancário. A distribuição gerencial também preserva rateios de recebimentos já existentes. Sem base suficiente, o movimento mantém sua alocação original, com aviso na simulação.

Na DRE, as parcelas distribuídas ficam na linha sintética **Rateio**, após as subclasses, com fundo roxo suave. Saem da subclassificação original somente nessa apresentação, conservando os dados originais para rastreabilidade. Totais usam união de fatos e contam cada parcela uma vez. Saldos bancários continuam lendo exclusivamente o fato bancário.


## Seleção por origem e múltiplos escopos

A escolha da origem limita as classificações/subclassificações aos movimentos realizados identificados nessa origem, antes dos rateios, incluindo distribuições por recebimento. O operador pode selecionar uma, várias ou todas, em um único critério. Escopos são preservados em `config.scopes` nas versões existentes, mantendo compatibilidade com cadastros de escopo único. Validação e detecção de conflitos abrangem todos os escopos sob o bloqueio da organização. Trocar a origem limpa escolhas anteriores; a base histórica de distribuição continua independente do escopo de origem.

Histórico: o filtro de centro de custos inclui tanto a origem preservada em base_managerial_identifications quanto os destinos efetivos. A busca e seleção mantêm um registro por movimento bancário, sem alterar os agregados da DRE ou duplicar valores.
