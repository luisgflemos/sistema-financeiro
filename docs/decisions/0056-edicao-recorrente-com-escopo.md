# Alterações de lançamentos recorrentes

Salvar a edição de uma ocorrência recorrente abre uma escolha sem opção previamente selecionada: Apenas este ou Este e os próximos. A prévia mostra quantidade e intervalo antes da confirmação; retornar à edição conserva o formulário. Isso inclui Valor Estimado e todos os demais campos editáveis.

A seleção segue a série e a ordem das ocorrências. Somente os campos efetivamente alterados no lançamento de origem são replicados. Informações individuais não alteradas permanecem. Vencimentos originais, revisões de data, diário, baixas e ocorrências anteriores são preservados. Cancelados e excluídos ficam fora da seleção.

A seleção é revisada no servidor por IDs, versões, estados e conteúdo da edição. Mudança concorrente invalida a prévia. Se houver baixa em qualquer ocorrência selecionada, o conjunto fica bloqueado sem alterações parciais; o operador pode escolher apenas a ocorrência atual. A operação é atômica e auditada por lançamento.

Testes verificam escopos, flag, valor, preservação de notas individuais e datas, rejeição de prévia desatualizada, ausência de gravação antes de confirmar e proteção das baixas.
