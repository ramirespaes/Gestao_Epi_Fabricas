# Gestão de EPIs — SafeWork

> Eu documento aqui a entrada do SafeWork na `main` do commit [`69b73171`](https://github.com/ramirespaes/Gestao_Epi_Fabricas/commit/69b73171ab8c7928b683638323c44f172127679b), com a E4 aprovada em 30/11/2026. Para decisões, evidências e estados anteriores, preservo o [README detalhado de 30/11](historico/implementacao/README-detalhado-ate-20261130.md). Distingo código integrado, CI aprovado, homologação e produção.

## Objetivo do sistema

Desenvolvi o SafeWork para gerir o ciclo dos Equipamentos de Proteção Individual (EPIs) por empresa, do cadastro e da necessidade do trabalhador à decisão da Segurança do Trabalho (SST), à entrega e ao histórico da ficha. Organizei os registros para permitir rastreabilidade, isolamento entre empresas e consulta conforme a autoridade de cada usuário.

## Principais funcionalidades

- Cadastro e consulta de trabalhadores, funções, setores e Grupos Homogêneos de Exposição (GHE).
- Gestão de materiais, tamanhos, lotes, validade do CA, movimentações e posição de estoque.
- Solicitação de EPI pelo trabalhador, decisão da SST, entrega direta ou por solicitação, confirmação de recebimento e ficha de EPI.
- Administração de contas, grupos, permissões e vínculos, com Portal do Cliente e Painel Privado.
- Relatórios e indicadores operacionais nos limites descritos pelos contratos técnicos.
- Fluxos de Portal, Painel e Totem documentados por etapa; não equiparo código versionado a publicação ou validação de ambiente.

Mantenho regras, restrições e situações de cada fluxo em [Estoque e solicitações](docs/sistema/estoque-e-solicitacoes.md), [Pessoas, GHE e acessos](docs/sistema/pessoas-ghe-e-acessos.md) e [Interfaces e autoatendimento](docs/sistema/interfaces-e-autoatendimento.md).

## Tecnologias utilizadas

| Camada | Tecnologia que uso |
|---|---|
| Backend | Node.js 22, CommonJS e Express 5. |
| Persistência | PostgreSQL 16, migrations SQL versionadas e repositórios com SQL parametrizado. |
| Frontend | HTML, CSS e JavaScript separados em `frontend/`, com pacotes de publicação controlados por allowlist. |
| Qualidade | `node:test`, `node:assert/strict`, Supertest, GitHub Actions e SonarCloud. |
| Segurança | Sessões opacas, Argon2id, MFA TOTP no Painel Privado, RBAC no servidor e auditoria. |

Confiro versões, dependências e fontes de verdade no código e em [Arquitetura](docs/sistema/arquitetura.md); não trato esta tabela como inventário de runtime implantado.

## Estrutura do projeto

Organizo o repositório por responsabilidade:

- Em `backend/`, mantenho API, serviços, repositórios, migrations e testes.
- Em `frontend/`, mantenho Portal, Painel, Totem, páginas, módulos e testes.
- Em `.github/`, mantenho workflows de CI e análise de qualidade.
- Em `deploy/`, mantenho o preparo da publicação de homologação.
- Em `docs/sistema/`, mantenho os contratos técnicos por assunto.

Descrevo os limites de cada camada no [contrato de arquitetura](docs/sistema/arquitetura.md).

## Frontend

Uso o Portal do Cliente para a entrada empresarial, o Painel Privado para a administração da plataforma e páginas operacionais conforme sessão e permissões efetivas. Mantenho o frontend separado da API e preservo os caminhos relativos e as allowlists dos pacotes publicados. Descrevo páginas integradas, protótipos, Totem e limites de publicação em [Interfaces e autoatendimento](docs/sistema/interfaces-e-autoatendimento.md) e [Fontes especializadas](docs/sistema/fontes-especializadas.md).

## Backend

Organizo o backend em rotas e controllers HTTP, serviços de negócio e repositórios SQL. Mantenho o contexto autenticado como fonte de empresa e ator, com transações e auditoria onde o domínio exige. Detalho dependências e decisões em [Arquitetura](docs/sistema/arquitetura.md) e [Segurança](docs/sistema/seguranca.md).

## API HTTP

Exponho os recursos empresariais pelo backend com validação de entrada e autorização no servidor. Para rotas, respostas, restrições de empresa e regras de pedidos, estoque e entrega, consulto [Estoque e solicitações](docs/sistema/estoque-e-solicitacoes.md), [Pessoas e acessos](docs/sistema/pessoas-ghe-e-acessos.md) e [Segurança](docs/sistema/seguranca.md). Preservo o inventário e as decisões datadas no [histórico integral](historico/implementacao/README-detalhado-ate-20261130.md).

## Banco de dados e migrations

Versiono as migrations com checksums e valido as mudanças de banco em schemas temporários de PostgreSQL 16 nos testes autorizados. A presença de uma migration no repositório não comprova aplicação em um banco persistente: verifico o estado no próprio banco antes de qualquer decisão operacional. Mantenho procedimentos e restrições em [Testes e PostgreSQL](docs/sistema/testes-e-postgresql.md), [Dicionário de dados](docs/sistema/dicionario-de-dados.md) e [Operação](docs/sistema/operacao.md).

## Segurança implementada

Aplico isolamento multiempresa, autenticação por sessão opaca, senhas com Argon2id, MFA TOTP no Painel Privado, RBAC no servidor, validação de entrada e trilhas de auditoria. Mantenho a proteção de origem, cookies e tratamento de dados conforme [Segurança](docs/sistema/seguranca.md). Não publico credenciais, tokens, cookies, dados pessoais ou evidências brutas no repositório.

## RBAC (Incremento 8)

Concedo acesso por recursos, operações e ações específicas; o backend revalida a autoridade mesmo quando a interface oculta uma função. Distingo a autoridade da SST, da entrega e da administração empresarial. Mantenho as regras de MASTER, grupos, vínculos e concessões em [Pessoas, GHE e acessos](docs/sistema/pessoas-ghe-e-acessos.md) e [Segurança](docs/sistema/seguranca.md).

## Testes e cobertura do backend

Executo quatro suítes no CI oficial da `main` [46514668589, tentativa 2](https://github.com/ramirespaes/Gestao_Epi_Fabricas/actions/runs/46514668589), concluído com sucesso no commit de referência:

| Suíte | Aprovados | Falhas | Outros |
|---|---:|---:|---|
| Backend unitário | 8.392 | 0 | 129 TODO em 8.521 casos. |
| Frontend | 4.423 | 0 | 7 pulados e 21 TODO em 4.451 casos. |
| Scripts HML com cobertura | 1.332 | 0 | 1 pulado em 1.333 casos. |
| Integração PostgreSQL 16 efêmero | 5.226 | 0 | 1 pulado e 4 TODO em 5.231 casos. |

Mantenho o gate local de 75% de linhas para o backend unitário. A suíte frontend gera LCOV no CI sem gate próprio. Para integração, exijo o banco de teste `gestao_epi_teste_local`, o preflight e schemas temporários; não aplico migrations em `public` durante os testes. Explico os comandos, a integridade dos artefatos e os limites em [Testes e PostgreSQL](docs/sistema/testes-e-postgresql.md).

## Qualidade e automação na referência de 30/11/2026

Confirmei na E4 a análise SonarCloud `fdd43f1d-e07d-4969-b283-772bcca0a680` para o SHA `69b73171ab8c7928b683638323c44f172127679b`:

| Indicador oficial | Resultado |
|---|---:|
| Cobertura geral / backend / frontend / código novo | 97,2% / 98,3% / 94,9% / 96,0%. |
| Quality Gate | OK, seis condições avaliadas, inclusive `new_coverage`. |
| Issues / bugs / vulnerabilidades / code smells / Security Hotspots | 0 / 0 / 0 / 0 / 0. |
| Duplicação geral / código novo | 3,9% / 0,0%. |
| Tamanho analisado | 112.814 ncloc em 876 arquivos. |

Mantenho a meta futura de duplicação geral de até 2%; os 3,9% medidos não a cumprem. Registrei no [histórico integral](historico/implementacao/README-detalhado-ate-20261130.md) as fotografias anteriores: 1.124 issues no `1a4192b`, 804 no `3fd43d9` e zero no `cbd079a`. Na Wiki preparada, concentro PRs, commits, datas, condições do gate e fontes na [evolução do SonarCloud e do CI](https://github.com/ramirespaes/Gestao_Epi_Fabricas/wiki/Evolucao-SonarCloud-e-CI-2026).

## CI/CD

Integrei os quatro relatórios LCOV ao CI na [PR #158](https://github.com/ramirespaes/Gestao_Epi_Fabricas/pull/158), protegi caminhos sensíveis com `CODEOWNERS` na [PR #159](https://github.com/ramirespaes/Gestao_Epi_Fabricas/pull/159) e separei a análise SonarCloud por `workflow_run` na [PR #160](https://github.com/ramirespaes/Gestao_Epi_Fabricas/pull/160). Produzo estes artefatos:

- `cobertura-unitario` para o backend unitário.
- `cobertura-integracao` para a integração PostgreSQL.
- `cobertura-frontend` para o frontend.
- `cobertura-hml` para os scripts de homologação.

Em cada artefato, confiro LCOV, TAP e `SHA256SUMS`; valido sua integridade e normalizo apenas cobertura de linhas antes da análise.

No [workflow SonarCloud 46536743146](https://github.com/ramirespaes/Gestao_Epi_Fabricas/actions/runs/46536743146), confirmei sucesso após o CI. Aplico A1 para recusar links simbólicos no commit analisado e A2 para recusar PR cujo head esteja atrás da `main`; uso código confiável da `main` para a normalização, sem executar o commit analisado. Protejo a `main` com RS-1, RS-2 e `CODEOWNERS` nos limites documentados em [Segurança](docs/sistema/seguranca.md).

Mantenho o CD de homologação separado do CI e do Quality Gate. Na E4, o [Deploy HML 46536743187](https://github.com/ramirespaes/Gestao_Epi_Fabricas/actions/runs/46536743187) recusou a reexecução por `PUBLICACAO_DUPLICADA`; não houve publicação na AWS nessa execução. Consulto [Publicação HML](docs/sistema/publicacao-homologacao.md) e [Automação de publicação](docs/sistema/publicacao-homologacao-automacao.md) antes de qualquer decisão de deploy.

## Execução essencial

Uso Node.js 22 e PostgreSQL 16 conforme os contratos. Para reproduzir a instalação e os checks do backend em ambiente autorizado, entro em `backend/`:

```bash
cd backend
npm ci --ignore-scripts
npm run db:migrate:status
npm run test:ci
```

Consulto o estado das migrations antes de iniciar a API; aplicar migrations a um banco persistente exige decisão separada. Com ambiente e banco configurados para esse fim, inicio o backend por `npm start`. Não trato o comando como prova de que homologação ou produção esteja pronta.

Para a suíte comum do frontend, entro em `frontend/` e uso `npm test` depois de instalar as dependências aprovadas:

```bash
cd frontend
npm ci --ignore-scripts
npm test
```

Para reproduzir a integração, consulto primeiro [Testes e PostgreSQL](docs/sistema/testes-e-postgresql.md): o comando oficial exige PostgreSQL autorizado e `DB_NAME=gestao_epi_teste_local`. Consulto [Operação](docs/sistema/operacao.md) para variáveis, execução e publicação; não incluo segredos em exemplos.

## Documentação técnica e Wiki

Uso o [índice por assunto](docs/README.md) para localizar contratos e dependências. Também mantenho [a pasta de documentação técnica](docs/sistema/), a [RFC histórica](RFC-V1) e o [registro detalhado do README](historico/implementacao/README-detalhado-ate-20261130.md).

Na [Wiki do SafeWork](https://github.com/ramirespaes/Gestao_Epi_Fabricas/wiki), apresento visão geral, requisitos, fluxos, tecnologias, testes, segurança, CI/CD e evidências. A página de evolução do SonarCloud está preparada para integração separada à Wiki; até sua publicação, o arquivo local da preparação é a fonte desta atualização.

## Estado do projeto

Mantenho como referência a `main` no commit `69b73171ab8c7928b683638323c44f172127679b` e a E4 aprovada em 30/11/2026. Registrei no documento histórico os estados de cada etapa com suas datas, PRs, commits e limites. Para conhecer o estado implementado por assunto, consulto os contratos; não transfiro automaticamente uma fotografia de outubro para novembro.

### Bloco 10 — Entrega real de EPI, ficha, confirmação e baixa de estoque por lote

Integrei as subetapas 10A–10J nas PRs #38–#42. Para invariantes de entrega e estoque, consulto [Estoque e solicitações](docs/sistema/estoque-e-solicitacoes.md); preservo o detalhamento por subetapa no [histórico](historico/implementacao/README-detalhado-ate-20261130.md).

### Bloco 11 — Ciclo de vida da senha e e-mail transacional (concluído no código)

Integrei as subetapas do ciclo nas PRs #44–#47. Distingo implementação do código da configuração de SMTP, DNS e URLs exigida para produção. Mantenho as regras de autenticação em [Segurança](docs/sistema/seguranca.md), os limites de implantação em [Operação](docs/sistema/operacao.md) e as decisões datadas no [histórico](historico/implementacao/README-detalhado-ate-20261130.md).

### Bloco 12 — Operação completa de EPI

Documentei etapas implementadas, validações e pendências de pedidos, SST, entregas, estoque, interfaces e gestão de usuários. Consulto [Estoque e solicitações](docs/sistema/estoque-e-solicitacoes.md), [Pessoas e acessos](docs/sistema/pessoas-ghe-e-acessos.md) e [Interfaces](docs/sistema/interfaces-e-autoatendimento.md) para as regras vigentes; preservo a cronologia detalhada no [histórico](historico/implementacao/README-detalhado-ate-20261130.md).

## Pendências e limites

- Mantenho a duplicação geral de 3,9% como dívida diante da meta futura de até 2%.
- Identifiquei U+FFFD em `backend/src/utils/pacote-padrao-erros.js:30` como origem do aviso de encoding; não corrigi o aviso.
- Não confirmei a origem do erro de Protobuf do plugin JS/TS, embora a análise E4 tenha terminado com sucesso.
- Preservo os TODO, pulados e validações manuais específicas registrados nas fontes; não os converto em aprovação adicional.
- Não presumo migrations aplicadas, runtime ativo, HML publicada pela E4 ou produção implantada a partir do código e do Quality Gate.

Consulto o [registro histórico integral](historico/implementacao/README-detalhado-ate-20261130.md) para decisões anteriores, provas e riscos aceitos. Uso os contratos por assunto para interpretar as regras técnicas atuais.
