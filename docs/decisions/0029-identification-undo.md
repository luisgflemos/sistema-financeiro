# Desfazer confirmações recentes

O operador pode desfazer uma ou mais das últimas dez classificações que confirmou na organização atual, pela tela Importar Extrato. A lista independe dos filtros de movimentos e inclui descrição, data bancária, conta, valor, classificação, subclassificação, centro e horário da confirmação.

O desfazimento acrescenta uma versão `UNDONE`, com dimensões vazias. Não apaga versões, sugestões, alocações, auditoria ou dados do extrato. A versão anterior deixa de compor os relatórios e o aprendizado; o movimento volta aos pendentes com sua versão incrementada para permitir nova classificação com controle de concorrência. Sugestões anteriores ao desfazimento ficam ocultas e a análise automática em lote não reaplica a sugestão descartada. Reavaliar explicitamente continua disponível.

A confirmação verifica novamente a organização, o operador, a janela de dez registros e a versão vigente, sob o bloqueio transacional da organização. Histórico de baixa (inclusive estornada), distribuição de recebimento, exclusão ou edição posterior impedem o desfazimento e aparecem com explicação na lista. O lote é atômico: qualquer conflito impede a operação inteira. A chave da confirmação permite repetir uma resposta perdida sem duplicar ações.

A auditoria registra os identificadores e versões anteriores, a nova versão, o operador, o horário e a confirmação do lote. A interface pede confirmação explícita antes de executar e preserva os filtros da lista.
