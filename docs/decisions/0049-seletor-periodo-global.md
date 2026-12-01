# Seletor de período compartilhado

Filtros de intervalo do Histórico/Importar Extrato, Extrato Bancário, DRE, Acompanhamento Financeiro e aplicação histórica de rateios usam o mesmo controle de Lançamentos: navegação por setas, atalhos de período, mês e intervalo personalizado. O padrão é Todo Período. Lançamentos mantém o mês atual. Fluxo de Caixa permanece com a seleção de datas e o horizonte de três meses já aprovados.

Todo Período remove limites opcionais nas consultas históricas. No Extrato Bancário, preserva a referência de abertura e os critérios de conciliação. Na aplicação do rateio, cobre o histórico disponível até hoje; o servidor fornece a primeira data e impede movimentos futuros. Modelos salvos de DRE e períodos deliberadamente selecionados pelo operador mantêm seus filtros.

Comparações usam o mesmo controle de intervalo onde havia datas livres, mantendo limites históricos, relação entre base/comparado e validação de períodos equivalentes. As seleções fechadas por mês/trimestre/semestre permanecem. Datas de cadastro (vencimentos, cobranças, aberturas/ajustes, recorrências e premissas) são campos de data e não filtros de período; permanecem individuais.

O controle compartilha estilos, IDs únicos, limites e opção de intervalos abertos nos relatórios. Escolhas são aplicadas atomicamente. Esc fecha somente o seletor, inclusive dentro de formulários modais.
