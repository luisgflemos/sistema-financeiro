# Abas de trabalho

Cada aba mantém sua tela montada, filtros, busca, rolagem e rascunhos. Abrir em nova aba é explícito no menu lateral, na barra de abas e nas linhas de movimentos/títulos. Ctrl/clique e botão do meio também abrem consultas em outra aba. Navegar normalmente substitui a tela atual; se há rascunho ou gravação em andamento, a tela é preservada e a navegação abre outra aba. Expandir um grupo do menu apenas revela suas opções.

Movimentos/títulos abertos em abas têm identidade por tipo e ID, impedindo duplicação de uma aba para o mesmo registro. A abertura consulta novamente o registro dentro da organização e conserva sua versão. Gravações continuam usando as APIs atuais e os controles de concorrência existentes; mudanças em outra aba não sobrescrevem um rascunho.

Diálogos e relatórios em tela inteira são suspensos quando a aba fica inativa; voltam ao estado anterior ao retornar. A barra de abas permanece acessível dentro de diálogos e relatórios expandidos. O bloqueio da rolagem é compartilhado entre janelas e respeita a aba ativa. IDs e relações de rótulos são isolados em cópias da mesma tela. O Fin mantém conversas e contexto separados por aba.

Alterações não salvas são sinalizadas. Fechar uma aba alterada ou trocar de organização/sair exige confirmação; operações em andamento impedem o fechamento. Ao mudar de organização, todas as abas e rascunhos anteriores são desmontados. Rascunhos financeiros e conversas não são persistidos no navegador; recarregar/sair com trabalho pendente usa o aviso nativo de saída.

Validação: navegação entre dois movimentos e dois títulos, campos independentes, deduplicação, salvamento único, cancelamento do descarte, versões e organização, preservação da busca, diálogos, tela inteira e largura móvel. Fixtures inteiramente sintéticas.
