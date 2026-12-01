# Comandos recorrentes na conversa

Pedidos de criação permanecem comandos mesmo quando a Fin consulta o histórico como apoio. O grupo aberto no fluxo não substitui a classificação explicitamente pedida para uma nova obrigação.

CREATE_ENTRIES usa saída estruturada também no Fluxo de Caixa. Sem valor ou primeiro vencimento, a Fin pergunta somente pelo que falta; dia mensal não autoriza inventar o mês inicial. Centro de custos, conta e cliente são opcionais. A conversa anterior permite completar o pedido sem repetir os dados.

Erros de formato recebem uma tentativa de correção interna em qualquer tela. Uma pergunta por decisão faltante substitui a tentativa inválida, sem acrescentar a mensagem genérica de falha. O texto corrigido é preservado no contexto de caixa.

Nenhuma obrigação é gravada pelo chat: continuam obrigatórias a prévia validada e a confirmação explícita. Testes sintéticos cobrem pedido incompleto, continuação, dimensões vazias, intenção com consulta histórica, reparo e ausência de gravação.
