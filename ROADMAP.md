# Roadmap de Desenvolvimento — Auto Visão Financeiro

**Versão:** 1.0 — 17/11/2026. Sem estimativas de prazo ainda; etapas condicionadas a critérios de aceite.

## Etapa 0 — Preparação técnica

- Inicializar repositório Git e definir estrutura de trabalho.
- Selecionar stack e estratégia de execução local (sugestão: React + TypeScript no frontend, FastAPI em Python no backend, PostgreSQL, migrações Alembic, testes automatizados).
- Criar `.env.example`, lint/format, testes, README e ambiente de desenvolvimento.
- Definir entidades essenciais, trilha de auditoria e migração inicial.

**Aceite:** aplicação inicia localmente, executa testes iniciais e banco migra de forma reproduzível.

## Etapa 1 — Cadastros e ingestão (primeiro MVP utilizável)

- CRUD de contas bancárias, classificação, subclasse, centro de custos, cliente/fornecedor.
- Importação Excel de clientes/fornecedores com prévia e deduplicação.
- Upload múltiplo de extratos com seleção de conta e prévia.
- Parser bancário modular, primeiro com CSV e OFX (a confirmar pelos extratos reais).
- Prevenção de duplicidades, armazenamento de arquivo original e log de importação.
- Tela de movimentos com filtro por conta, período, C/D e descrição.

**Aceite:** arquivos de duas contas diferentes são importados em lote e reimportações não geram duplicatas.

## Etapa 2 — Reconhecimento, vínculos e Processos Automáticos

- Associação de descrições bancárias a clientes/fornecedores por busca, clique e arrastar/soltar.
- Classificação e subclassificação inline; observações adicionais.
- Cadastro de regras determinísticas e fila de sugestões.
- Estados reconhecido/sugestão/pendente/Processos Automáticos.
- Regras de aplicações/resgates automáticos e transferências próprias, sem efeito nos relatórios gerenciais.
- Auditoria de confirmações/correções.

**Aceite:** um extrato de teste produz reconhecimento explicado, pendência tratável e neutralização correta de aplicações/resgates.

## Etapa 3 — Rateios inteligentes

- Regras por classificação/subclassificação: linear, por faturamento e percentual personalizado.
- Cadastro e fechamento de base de faturamento por centro de custos.
- Preview de distribuição, ajustes manuais e tratamento de arredondamentos.
- Preservar histórico/snapshot da regra aplicada.

**Aceite:** rateio de R$ 10.000 entre cinco centros fecha R$ 10.000 em todos os métodos sem multiplicar o lançamento bancário.

## Etapa 4 — Fluxo de caixa e projeções

- Fluxo realizado por banco, unidade, centro de custos, grupo e consolidado.
- Saldos bancários conciliáveis e pendências destacadas.
- Motor de recorrência/tendência por grupos de contas; cenários e premissas rastreáveis.
- Gráficos e exportações.

**Aceite:** saldos batem com extratos; projeção está separada do realizado; transferências internas não inflacionam caixa consolidado.

## Etapa 5 — DRE gerencial e controle mensal

- Plano de contas gerencial mapeado para estrutura de DRE.
- DRE em regime de caixa por unidade e consolidado.
- Conciliação mensal, trilhas de aprovação, controle de períodos encerrados.
- Preparação (não implantação automática) de expansão futura para regime de competência.

**Aceite:** DRE gerencial reproduz somatórios reconhecidos e rateados com exclusão de Processos Automáticos.

## Atividades transversais

- Testes de importação, arredondamento, transferências, Processos Automáticos e permissões.
- Segurança dos dados financeiros e pessoais; backups e migrações reversíveis.
- Usabilidade com teclado, mensagens claras, baixa fricção e ações em lote.
- Registro de decisões técnicas em `docs/decisions/`.

## Primeiro comando recomendado ao Codex

> Leia AGENTS.md, PRD.md, REGRAS_NEGOCIO.md, BANCO_DADOS.md e ROADMAP.md. Inicialize a base do projeto (frontend React/TypeScript, API FastAPI, PostgreSQL e migrações), crie cadastros fundamentais e fluxo de importação de extratos com prévia, preservação do bruto e idempotência. Não implemente automações de alto risco nem invente layouts bancários. Crie testes e demonstre um fluxo local funcional com dados sintéticos. Registre escolhas e itens pendentes.


### Correção multibanco — dezembro/2026

- Adaptador Bradesco Net Empresa XLSX/CSV, com saldos, totais e seções repetidas conferidos.
- Alternativa de mapeamento explícito para outros extratos tabulares XLSX/CSV, com prévia, conta e intervalo de linhas.
- Ordem original crescente/decrescente preservada no cálculo do saldo; datas escolhidas antes da deduplicação.
- Testes usam apenas arquivos sintéticos.


### Critérios de Rateio — implementação de dezembro/2026

Cadastro no Gerencial com origem e destinos livres, classificação inteira ou subclasse, divisão igual, percentuais explicados ou bases históricas de receitas/despesas/classificações. Simulação, confirmação idempotente, snapshots, reversão e linha Rateio roxa na DRE. Arquivo bancário e saldos originais preservados.


### Cabeçalho de Lançamentos

Períodos navegáveis e personalizados, busca e conta, filtros recolhíveis por dimensões e data, indicadores de vencidos/hoje/a vencer/realizados/total, com dados calculados no servidor antes da paginação e seleção em lote limitada à consulta. Diário e vencimento original preservados.

DRE: classificações já utilizadas ficam bloqueadas na lista de campos, com destaque verde e selo Em uso; clique, arraste e cargas de arraste antigas não repetem a linha. Remover a linha libera o campo novamente.

Rateio histórico: resolução assistida de base zerada por parcela; confirmação da base do próprio mês, percentuais manuais justificados ou adiamento explícito sem bloquear as demais. Decisões preservadas em snapshots/auditoria, com prévia recalculada e critério original mantido.

DRE: expansão de despesas em grupos de apropriação direta e de rateio com subclassificações, ocultação de itens zerados no recorte e preservação das referências de totalizadores salvos. Selo Em uso e bloqueio padronizados também para centros e períodos.

Histórico: indicador Rateado e consulta Visualizar Rateio dentro do movimento, com origem/destinos, base congelada, percentuais, valores e exceções. Somente aplicações vigentes, com consulta isolada por organização e sem recalcular os critérios.

DRE: totalizações intencionais com bordas contínuas e sombra discreta nas linhas e colunas, preservando as cores por natureza e a leitura dos cruzamentos.

DRE: visualização em tela inteira com botão à esquerda do título e saída por botão/Esc; matriz ocupa a área útil, sem controles de montagem, preservando filtros e modelo. Navegação por teclado e restauração da página validadas.

Filtros de período padronizados em Histórico, Extrato Bancário, DRE, Acompanhamento e rateio histórico, com Todo Período inicial. Comparações preservam equivalência e limites. Lançamentos segue mês atual e Fluxo de Caixa mantém o horizonte aprovado.

- Comandos recorrentes da Fin: intenção preservada ao consultar histórico, saída estruturada no fluxo, perguntas por dados faltantes e reparo de formato antes da prévia (decisão 0050).

- Atalhos de histórico limitados ao último movimento disponível, por organização/conta, sem alterar o horizonte de previsões (decisão 0051).

- Lançamentos: flag Valor Estimado desmarcada por padrão, marcação nas recorrências, destaque em turquesa e filtro por precisão do valor (decisão 0052).

- Agenda de Caixa em tela inteira, preservando filtros e ações, chat e caixas de revisão; saída por botão ou Esc (decisão 0053).

- Acompanhamento Financeiro: tela inteira em Realizado por Mês e Comparativo de Períodos, com filtros, hierarquia e detalhes ativos (decisão 0054).

- Comparativo: oculta resultado anterior ao alterar períodos, com atualização pendente explícita; cobertura de Todo Período mantida nas telas históricas (decisão 0055).

- Valor Estimado passa a usar turquesa, distinguindo a marcação das cores de vencimento e situação.

- Edição recorrente exige escolher Apenas este ou Este e os próximos, com prévia versionada e replicação somente dos campos alterados (decisão 0056).

- Totalizadores de Lançamentos alinhados às bordas da tabela, sem recuos laterais no desktop e celular.

- Perda de títulos a receber com justificativa obrigatória, prévia individual/recorrente, retirada do saldo da projeção, filtro, consulta e reabertura auditada (decisão 0057).

- Colunas numéricas centralizadas com os cabeçalhos em Lançamentos, extratos, Histórico, relatórios gerenciais, importações e detalhes; descrições preservadas à esquerda.

- Salvar e próximo respeita a ordem completa da seleção atual, sem retornar aos pendentes anteriores, inclusive entre páginas; ao terminar, encerra a sequência.

- Histórico: Centro de Custos ocupa o lugar do filtro Extrato; Data, Conta, Histórico, Classificação e Subclassificação em colunas próprias, com Valor centralizado e situação chamada Movimento. Natureza distingue créditos/débitos; Pendentes de identificação mantém a nomenclatura aprovada.

- Preparar Datas do Fluxo: filtro pesquisável de créditos/débitos, combinado com pesquisa e pendências, limpando a seleção ao trocar a natureza.

- Carteira Conta Azul: prévia, vínculo a clientes existentes, títulos quitados/perdidos/em aberto, histórico recebido sem criar movimentos bancários, filtro por origem e conferência imutável da carga (decisão 0058).

- Grupos de Clientes: nomes à esquerda; cabeçalho e quantidade centralizados.
- Total do Período na carteira passa a somar recebido/pago e saldo aberto, preservando recebimentos anteriores às perdas. Filtro explícito Sem cancelados e perdas (decisão 0059).
