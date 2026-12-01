# SafeWork — Governança e Diretrizes de Desenvolvimento

O desenvolvimento do SafeWork segue critérios de segurança, integridade, rastreabilidade e controle de alterações. Como responsável pelo projeto, defino o escopo, os critérios de aceite e as autorizações de cada etapa.

Antes de iniciar qualquer atividade, consulte a [governança do projeto](docs/governanca/agentes.md), o [índice da documentação](docs/README.md) e os contratos técnicos relacionados ao escopo.

## Diretrizes obrigatórias

- Identificar o repositório, worktree, branch e commit de referência.
- Respeitar o escopo aprovado e as autorizações de operações Git.
- Preservar alterações locais, trabalhos paralelos, evidências, memórias e arquivos protegidos, incluindo as configurações específicas do Totem.
- Manter RBAC, isolamento multiempresa, criptografia, auditoria, integridade e privacidade.
- Proteger credenciais, tokens, cookies e demais informações sensíveis.
- Preservar migrations históricas e utilizar ambientes PostgreSQL autorizados, com schemas temporários isolados e limpeza controlada.
- Solicitar autorização específica para operações envolvendo infraestrutura, serviços persistentes, backups, restauração, AWS e produção.
- Priorizar os recursos e serviços existentes, sem ampliar permissões ou contornar controles de segurança.
- Executar os testes obrigatórios e registrar resultados comprovados.
- Manter os contratos técnicos atualizados conforme as alterações autorizadas.
- Interromper a execução quando houver riscos, conflitos ou operações não autorizadas.

## Controle de alterações

A aprovação de uma etapa não autoriza automaticamente staging, commit, push, merge ou publicação.

Decisões históricas não substituem autorizações vigentes. Divergências devem ser reconciliadas com a base aprovada e as orientações atuais.

Alterações permanentes e modificações em registros de memória exigem autorização específica.
