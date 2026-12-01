# Estado técnico de referência — 02/11/2026

## Atualização datada — main de 30/11/2026

Registrei a `main` remota em `69b73171ab8c7928b683638323c44f172127679b` após a PR #160. Na análise automática `bfc6b26f-c770-4ab9-a609-2c63e85ee0fa`, confirmei Quality Gate OK em cinco condições e cobertura ainda ausente; no workflow 46517904129, registei `skipped`. Depois, na E4, confirmei o [CI 46514668589, tentativa 2](https://github.com/ramirespaes/Gestao_Epi_Fabricas/actions/runs/46514668589) e o [workflow SonarCloud 46536743146](https://github.com/ramirespaes/Gestao_Epi_Fabricas/actions/runs/46536743146) com sucesso. Na análise `fdd43f1d-e07d-4969-b283-772bcca0a680`, confirmei cobertura geral 97,2%, backend 98,3%, frontend 94,9%, código novo 96,0%, Quality Gate OK em seis condições, zero issues e Security Hotspots, duplicação geral 3,9% e nova 0,0%, 112.814 ncloc e 876 arquivos. Mantenho a meta final de duplicação geral ≤ 2%. Na E4, o [Deploy HML 46536743187](https://github.com/ramirespaes/Gestao_Epi_Fabricas/actions/runs/46536743187) recusou a reexecução por `PUBLICACAO_DUPLICADA`, sem publicação na AWS. Mantenho a fotografia de 02/11 abaixo como histórico, sem extrapolar seu estado de banco, homologação ou produção para esta data.

Esta é uma fotografia documental, não uma declaração de produção ou auditoria nova
de ambiente. Fonte de escrita: repositório principal identificado na AD-02, com
CLAUDE/README iguais aos da main local; contratos associados à main local
`efea5bad7fd433f699b78831a01c69866438f2ab`. Nenhum fetch/pull/checkout foi executado.

## Versões e integridade reutilizadas

- Main local e referência armazenada origin/main coincidiam na AD-02; isso não
  comprova sincronização com GitHub. A main local manteve o SHA acima na preparação.
- Branch fonte: feature/dashboard-legenda-hover-20261022, HEAD
  e4f83ba50af4ff847b3a31438634a22afc22ce65; um commit exclusivo frente à main, que
  tinha 32 exclusivos. Não é a árvore mais recente do software.
- Backend CommonJS, engines Node >=22; CI Node 22/PostgreSQL 16. Não ESM implícito.
- Main local: 96 SQL canônicos até 096, sem 088. Branch fonte: 90 até 090.
  Digests contra manifestos conferidos na AD-02 sem divergência, não reexecutados.
- 091: contatos operacionais da empresa e versão; 092/093: suporte/conversa;
  094/095: encarregado LGPD/CNPJ; 096: histórico de situações do colaborador.
- Migrations versionadas não significam aplicadas. Nenhum banco foi consultado.
- 096: mudança aditiva de situações; datas efetivas exigidas para desligar/afastar/
  retornar; ativar inativo sem essa exigência; não captar motivo médico. Admissão
  não pode ultrapassar primeiro evento; preservar histórico, tenant e auditoria.
  Relato do mestre, associado ao código integrado localmente; homologação atual
  e aplicação em banco não foram revalidadas nesta etapa.
- CI configurada: backend unitário/cobertura mínima 75%, checksums, frontend e
  integração serial PostgreSQL efêmero com guarda própria. Configuração não é
  resultado atual de execução; nenhum teste foi executado nesta preparação.

## Limites de atualidade

Contratos extraídos registram etapas de outubro com suas garantias e ressalvas.
Novo texto não declara upload, prévia visual, Token, backups ou produção homologados.
O mestre de 01/11 é compilação de continuidade: portas/PIDs, migrations aplicadas
e estados de frentes são relatos datados. Resolver dependência operacional exige
consulta específica autorizada; não refazer auditoria geral por rotina.
As decisões permanentes atuais estão na governança. Fontes antigas ficam íntegras
no local original; cópias nesta pasta foram sanitizadas para revisão pública.

## Pendências relevantes à adoção

Supervisão revisa rastreabilidade, regras da memória e segurança pública. Validar
carregamento nos agentes antes de substituir entradas. Resolver conflitos sem
prova conforme registro próprio; preservar Totem e D-ORF-6. Nenhuma publicação,
Git de alteração ou migração de dados está autorizada pela existência destes MD.
