# Seleção hierárquica dos componentes de totalização da DRE

A caixa de totalização preserva a árvore da matriz: classificação e subclasses, ou grupos de colunas e seus detalhes. Marcar um grupo seleciona todo o seu conteúdo com uma única referência. Ao retirar um descendente, a seleção se converte nas demais partes e o grupo indica seleção parcial. Ao marcar novamente o grupo, as referências dos descendentes são substituídas pela referência do grupo.

Classificações/grupos, detalhes e totalizações anteriores têm recuo, expansão e estilos visuais distintos, com rótulos textuais. A pesquisa mantém os ancestrais dos resultados e não restringe o alcance da seleção de um grupo. Somente componentes anteriores à posição do totalizador ficam disponíveis.

O motor continua usando união de conjuntos para impedir dupla contagem, inclusive entre totalizações anteriores e seus componentes. Quando houver movimentos sem subclassificação, a árvore inclui Sem subclassificação para permitir seleções parciais sem perder essa parcela silenciosamente.
