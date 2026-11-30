# Resolução de importações de cadastros na revisão

O operador pode corrigir os campos mapeados de uma linha ou ignorá-la antes de confirmar a importação. As escolhas revalidam o lote completo, podem ser desfeitas e não modificam o arquivo original nem sobrescrevem cadastros existentes.

A API aceita somente números de linha presentes no arquivo e correções para campos mapeados. Valores fixos do lote permanecem fixos. A validação não grava cadastros; a confirmação continua transacional e revalida todos os registros. Linhas ignoradas são explícitas no resumo; conflitos não resolvidos bloqueiam a gravação. A auditoria registra o hash do arquivo, as linhas ignoradas e os nomes dos campos corrigidos, sem copiar dados pessoais para esse evento.

Na DRE, a lista oferece uma única dimensão Ano/Mês, identificada por YYYY-MM e apresentada como nov/2026. O suporte de leitura de modelos antigos com Ano separado é preservado.
