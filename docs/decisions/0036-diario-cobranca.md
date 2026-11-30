# Vencimento original e Diário de Cobrança

O vencimento original do título é imutável. A programação financeira usa a última Data Revisada do Diário de Cobrança; sem revisão, usa o vencimento original. A situação Vencido/A vencer continua baseada no vencimento original, preservando o acompanhamento do atraso contratual.

Cada contato registra automaticamente data/hora e operador, nova data prevista obrigatória e resumo da conversa. Registros são acrescentados e não sobrescritos. Reprogramações no fluxo e em lote acrescentam um follow-up chamado Revisão de Fluxo de Caixa a cada título afetado, inclusive títulos parcialmente baixados. Títulos baixados/cancelados permitem consulta, sem nova reprogramação.

cash_entry_dates passa a ser a fonte única dessas revisões, incluindo as já existentes. A edição comum não altera vencimentos. A migração recupera o original da primeira alteração registrada na auditoria e converte alterações antigas de vencimento em acompanhamentos, preservando operador/data disponíveis. Onde não há evidência anterior, preserva-se a data existente sem inventar informação.

Toda gravação valida organização, versão e estado, é idempotente, auditada e atômica. A proteção de imutabilidade também existe no banco. Nenhum dado do extrato nem valor de baixa é modificado.
