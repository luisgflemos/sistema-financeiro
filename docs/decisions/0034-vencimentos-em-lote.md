# Seleção e alteração de vencimentos

Lançamentos permite selecionar individualmente, marcar a página ou selecionar todos os registros filtrados, inclusive fora da página visível. Ao mudar organização, filtros ou dados, a seleção é descartada para evitar atribuições acidentais. As somatórias usam centavos inteiros e apresentam previsto, realizado, a receber, a pagar e saldo em aberto com sinal financeiro.

A nova data é única para a seleção. Uma conferência somente leitura informa quantos títulos abertos/parciais serão alterados e quantos baixados/cancelados serão preservados. Não se altera valor, classificação, recorrência de outras ocorrências ou histórico de baixas. A confirmação é atômica, auditada, idempotente e verifica versões e snapshot de saldos/programações. Quando existe uma data de caixa sobrescrita, uma nova programação auditável a alinha ao novo vencimento, sem apagar a anterior.

Os testes usam somente dados sintéticos e cobrem seleção além de 100 itens, quitação parcial, cancelados, organização incorreta, alterações concorrentes, programação de caixa e repetição da confirmação. O teste de navegador verifica somas com receitas/despesas, conferência sem gravação e confirmação da data.
