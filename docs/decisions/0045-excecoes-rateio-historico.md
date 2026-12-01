# Resolução assistida do rateio histórico

Base histórica zerada produz pendência com intervalo consultado, critério e destinos, além da simulação do próprio mês do movimento. Nenhuma alternativa é aplicada sem decisão do operador.

Por parcela de origem, o operador pode confirmar a base do próprio mês, definir percentuais exatos com justificativa ou deixar pendente e aplicar as demais parcelas. A base alternativa mantém natureza/filtros e destinos do critério; se também estiver zerada, não pode ser utilizada. Não há divisão igual presumida.

A escolha é exclusiva daquele lançamento e não modifica o cadastro do critério. O servidor valida pertencimento ao lote/organização, destinos e fechamento de 100%, recalcula no momento da aplicação e confere o token da prévia. Snapshots das aplicações preservam decisão, base original, base utilizada, pesos e parcelas; o lote audita os casos deixados pendentes. Idempotência, reversão e dados bancários originais são preservados.
