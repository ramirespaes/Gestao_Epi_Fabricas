# SafeWork — Governança e Diretrizes de Desenvolvimento

O desenvolvimento do SafeWork segue critérios de segurança, integridade, rastreabilidade e controle de alterações. Como responsável pelo projeto, defino o escopo, os critérios de aceite e as autorizações de cada etapa.

Uma etapa autorizada compreende as leituras, edições e testes necessários ao escopo aprovado, respeitando as restrições operacionais.

Antes de iniciar qualquer atividade, consulte a [governança do projeto](docs/governanca/agentes.md), o [índice da documentação](docs/README.md) e os contratos técnicos relacionados à tarefa. Amplie a consulta somente quando necessário por dependência ou segurança.

## Diretrizes obrigatórias

- Identificar o repositório, worktree, branch e commit de referência.
- Permitir operações Git de leitura. Operações de alteração exigem autorização específica.
- Preservar alterações locais, trabalhos paralelos, duplicados, memórias, evidências e arquivos protegidos, incluindo as configurações operacionais e os complementos externos do Totem.
- Manter RBAC no servidor, isolamento multiempresa, criptografia, auditoria, integridade e privacidade.
- Proteger credenciais, tokens, cookies e demais informações sensíveis.
- Preservar migrations históricas. A criação de uma migration não autoriza sua aplicação.
- Utilizar PostgreSQL real nos testes de migrations, em ambiente autorizado, com schema temporário exclusivo, search_path restrito e limpeza controlada. Nunca aplicar migrations de teste no schema public.
- Solicitar autorização específica para operações envolvendo serviços persistentes, backups, restauração, infraestrutura, AWS e produção.
- Priorizar serviços e portas existentes. Reiniciar serviços locais somente quando previsto e autorizado.
- Não instalar ferramentas, ampliar permissões, alterar o runtime por conveniência ou contornar controles de segurança.
- Executar os testes obrigatórios, proporcionalmente ao risco, e registrar resultados comprovados.
- Manter os contratos técnicos atualizados conforme as alterações autorizadas.
- Reutilizar evidências válidas, identificando sua origem e limitações. Não declarar testes que não foram executados.
- Interromper a execução ao concluir o escopo ou identificar riscos, conflitos e operações não autorizadas.

## Controle de alterações

A aprovação de uma etapa não autoriza automaticamente staging, commit, push, merge ou publicação.

Decisões históricas não substituem autorizações vigentes. Divergências devem ser reconciliadas com a base aprovada e as orientações atuais.

Alterações permanentes e modificações em registros de memória exigem autorização específica.

## Aplicação das diretrizes

Respeitar também as instruções específicas dos diretórios envolvidos. A consulta à governança comum e aos contratos técnicos é obrigatória, independentemente do carregamento automático de outros documentos.

Não carregar históricos completos por rotina.
