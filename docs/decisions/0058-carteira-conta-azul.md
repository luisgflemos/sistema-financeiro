# Carteira externa de Contas a Receber

Decisão aprovada pelo operador: importar todos os títulos da carteira Conta Azul, vinculados aos clientes existentes, com a classificação, subclassificação e centro de custos definidos na prévia. Não criar clientes ou movimentos bancários automaticamente.

- Valor total recebido da parcela é o recebido histórico. Valor da parcela em aberto é o saldo a receber. Não substituir essas colunas por principal recebido ou total previsto.
- Situação na origem preservada: Quitado, Atrasado, Em aberto e Perdido/Desconsiderado. No Finare, vencidos e futuros mantêm o saldo a receber; quitados encerram o título; perdas encerram somente o saldo remanescente.
- Juros, multas, descontos, competência, data prevista, último pagamento, referência e observações da origem permanecem no snapshot auditável. A data de competência não é inventada como data de emissão.
- Recebimentos externos entram exclusivamente no controle da carteira. Não criam transações bancárias, baixas vinculadas a extratos, DRE, realizado gerencial ou saldo bancário. O saldo aberto participa do fluxo de caixa; histórico quitado e perda não participam da projeção.
- Recebimentos parciais anteriores à perda são preservados. Ajustes entre valor original e saldo aberto são explicados pelo snapshot da origem, sem adulterar o valor original do título.
- Os títulos são individuais quando a exportação não declara recorrência. Parcelas existentes não geram novas parcelas futuras.
- Todos os títulos recebem a observação e origem Conta Azul, pesquisáveis e filtráveis. A conferência mantém totais da carga por situação separados dos saldos atuais, que podem mudar com novas baixas.
- Prévia obrigatória, importação atômica, vínculo exato por documento ou nome único, resolução explícita de cliente ambíguo, revalidação da prévia e idempotência por organização/origem/título. Mudança de título já importado não sobrescreve a carteira silenciosamente.

As datas efetivas e aprendizagem de padrões para títulos nativos permanecem no plano conceitual; esta decisão só preserva a informação existente da carteira externa.
