# Instalação dos diretórios do executor privilegiado do Nginx

Procedimento manual e versionado para preparar ou conferir os diretórios usados pelo executor (`executor-privilegiado.js`, iniciado só pelo `lancador-executor.sh`).

Não é um instalador automático. Executá-lo exige autorização específica para o ambiente, e cada passo é registrado em evidência.

**O que o procedimento cobre:**

- caminhos operacionais da configuração `/etc/safework/executor-nginx.json` e cadeia de diretórios que o Nginx precisa atravessar;
- verificação de dono, modo e links;
- verificação final pelo próprio executor.

**O que não cobre:**

- pacote fechado (`/opt/safework/executor-nginx` e manifesto), unidades systemd do executor (seção C.3) e configuração do Nginx, que têm procedimentos próprios. Não há regra de sudoers: o agente só conecta no socket local da unidade;
- bases dos componentes, que pertencem ao instalador de releases;
- remoção ou reparo de gerações. Isso é do runbook de recuperação manual (v2, seções 2 e 5).

## Estrutura exigida

| Caminho (valor padrão; vale o da configuração) | Dono | Modo | Motivo |
|---|---|---|---|
| `/var/lib/safework` | root:root | 0755 | travessia até as gerações e o link |
| `/var/lib/safework/geracoes` (`geracoes`) | root:root | **0755** | o worker do Nginx (sem root) lê o `versao.json` de cada geração |
| `/var/lib/safework/nginx` (diretório de `link`) | root:root | 0755 | o Nginx resolve as inclusões do link `ativa` |
| `/var/lib/safework/manifestos` (`manifestos`) | root:root | **0700** | sensível |
| `/var/lib/safework/custodia` (`custodia`) | root:root | **0700** | sensível: blobs extraídos |
| `/var/lib/safework/registros` (`registros`) | root:root | **0700** | sensível: aprovações, ponto anterior, trava e marcador |
| `/etc/safework` | root:root | 0755 | diretório da configuração |
| `/etc/safework/executor-nginx.json` | root:root | 0600 | configuração |

**Regras verificadas pelo executor** (`lerConfig`):

- cada caminho operacional é absoluto, sem link em nenhum componente, de root e sem escrita de grupo ou outros;
- `geracoes` e **todos os ancestrais até `/`** têm x para dono, grupo e outros. Caso contrário: `GERACAO_INACESSIVEL_AO_NGINX`.

**Dentro de cada geração** (criadas só pelo executor; nunca à mão):

- diretórios 0755;
- `portal/versao.json` e `painel/versao.json` 0644;
- configurações `*.conf` 0600.

**Por que a umask do lançador não muda:** o lançador fixa `umask 077`, que protege custódia, registros, trava e marcador. As gerações definem os próprios modos explicitamente. **Não altere o umask do lançador.**

## Regras do procedimento

- Rodar todos os blocos na mesma sessão root de `sh` ou `bash`, com `umask 077`. **Não use zsh:** ele não trata `0755` como octal na aritmética da seção C.1 e reprovaria qualquer diretório. Os modos vêm sempre de `install -d -m`, um diretório por vez, nunca do umask nem de `mkdir -p`. Cada bloco também usa `set -eu` e encerra a sessão em qualquer divergência.
- **Nunca** usar `chmod -R`, `chown -R`, `rm -r` ou `mv` sobre esses caminhos.
- **Nunca** sobrescrever o que já existe: instalação existente só é **conferida** (seção B).
- **Nunca** corrigir automaticamente uma divergência numa instalação existente: registrar e parar (seção D).
- Registrar cada comando, saída e horário em `03-evidencias/<rodada>/`, com `SHA256SUMS`.

Variáveis usadas nos blocos (ajuste conforme a configuração vigente):

```sh
set -eu
umask 077
S=/var/lib/safework
CFG=/etc/safework/executor-nginx.json
EV=/root/instalacao-executor-$(date -u +%Y%m%dT%H%M%SZ)
[ ! -e "$EV" ] && [ ! -L "$EV" ] || { echo "INTERROMPER: evidência já existe"; exit 1; }
install -d -o root -g root -m 0700 "$EV" || exit 1
```

## A. Instalação nova (nenhum dos caminhos existe)

**A.1. Pré-condições.** Interrompa se alguma falhar.

```sh
set -eu
for p in "$S" "$S/geracoes" "$S/nginx" "$S/manifestos" "$S/custodia" "$S/registros"; do
  [ ! -e "$p" ] && [ ! -L "$p" ] || { echo "JA_EXISTE $p: use a seção B"; exit 1; }
done
for d in /var/lib /var /; do
  [ ! -L "$d" ] || { echo "INTERROMPER: link $d"; exit 1; }
  stat -c '%U:%G %a %n' "$d" || { echo "INTERROMPER: stat $d"; exit 1; }
done > "$EV/ancestrais-antes.txt"
cat "$EV/ancestrais-antes.txt"
```

**A.2. Criação** (um diretório por vez, do mais externo para o mais interno, dono e modo explícitos):

```sh
set -eu
install -d -o root -g root -m 0755 "$S" || exit 1
install -d -o root -g root -m 0755 "$S/geracoes" || exit 1
install -d -o root -g root -m 0755 "$S/nginx" || exit 1
install -d -o root -g root -m 0700 "$S/manifestos" || exit 1
install -d -o root -g root -m 0700 "$S/custodia" || exit 1
install -d -o root -g root -m 0700 "$S/registros" || exit 1
```

**A.3. Configuração.** Só se `$CFG` não existir: confere o diretório pai preexistente sem alterá-lo, ou cria-o se ausente. Grava a partir do modelo revisado, nunca sobre um arquivo existente.

```sh
set -eu
[ ! -e "$CFG" ] && [ ! -L "$CFG" ] || { echo "CONFIG_JA_EXISTE: use a seção B"; exit 1; }
PAI_CFG=$(dirname "$CFG")
if [ -e "$PAI_CFG" ] || [ -L "$PAI_CFG" ]; then
  [ ! -L "$PAI_CFG" ] && [ -d "$PAI_CFG" ] || { echo "INTERROMPER: diretório de configuração inválido"; exit 1; }
  [ "$(stat -c '%u:%g:%a' "$PAI_CFG")" = '0:0:755' ] || { echo "INTERROMPER: dono ou modo de $PAI_CFG"; exit 1; }
else
  install -d -o root -g root -m 0755 "$PAI_CFG" || exit 1
fi
install -o root -g root -m 0600 /root/executor-nginx.json.revisado "$CFG" || exit 1
```

Siga para a **seção C**.

## B. Instalação existente (somente conferência; nada é alterado)

```sh
set -eu
: > "$EV/estrutura-existente.txt"
for p in "$S" "$S/geracoes" "$S/nginx" "$S/manifestos" "$S/custodia" "$S/registros" /etc/safework "$CFG"; do
  [ ! -L "$p" ] || { echo "INTERROMPER: link $p"; exit 1; }
  case "$p" in
    "$S"|"$S/geracoes"|"$S/nginx"|/etc/safework) tipo=d; modo=755 ;;
    "$S/manifestos"|"$S/custodia"|"$S/registros") tipo=d; modo=700 ;;
    "$CFG") tipo=f; modo=600 ;;
    *) echo "INTERROMPER: caminho inesperado $p"; exit 1 ;;
  esac
  if [ "$tipo" = d ]; then [ -d "$p" ] || { echo "INTERROMPER: diretório ausente ou inválido $p"; exit 1; }
  else [ -f "$p" ] || { echo "INTERROMPER: arquivo ausente ou inválido $p"; exit 1; }
  fi
  [ "$(stat -c '%u:%g:%a' "$p")" = "0:0:$modo" ] || { echo "INTERROMPER: dono ou modo de $p"; exit 1; }
  stat -c '%U:%G %a %F %n' "$p" >> "$EV/estrutura-existente.txt" || exit 1
done
cat "$EV/estrutura-existente.txt"
```

O bloco compara automaticamente dono, modo, link, tipo e existência com a tabela "Estrutura exigida". Qualquer divergência interrompe o procedimento (seção D).

Não aplique `chmod`/`chown`. Um diretório mais aberto que o exigido (por exemplo, `registros` 0755) também é divergência.

## C. Verificações finais (nova e existente)

**C.1. Cadeia até a raiz atravessável e sem links:**

```sh
set -eu
p="$S/geracoes"; : > "$EV/cadeia.txt"
while :; do
  if [ -L "$p" ]; then echo "LINK $p" >> "$EV/cadeia.txt"
  else
    m=$(stat -c '%a' "$p") || exit 1; r=ok
    [ $(( 0$m & 0111 )) -eq $(( 0111 )) ] || r=SEM_TRAVESSIA
    detalhe=$(stat -c '%U:%G %a' "$p") || exit 1
    echo "$r $detalhe $p" >> "$EV/cadeia.txt"
  fi
  [ "$p" = / ] && break; p=$(dirname "$p")
done
cat "$EV/cadeia.txt"
if grep -qv '^ok ' "$EV/cadeia.txt"; then echo "INTERROMPER: cadeia com link ou sem travessia"; exit 1; fi
```

**C.2. Gerações com modos exatos e diretórios públicos sem dados sensíveis.** Nenhuma divergência é reparada aqui.

- Em `$S` só existem os seis diretórios previstos. Nenhum arquivo solto e nenhum link.
- Em `geracoes`, só `versao.json` é legível por outros.
- `nginx` contém só o link `ativa` (ou nada, numa instalação nova).

```sh
set -eu
find "$S" -mindepth 1 -maxdepth 1 ! \( -type d \( -name geracoes -o -name nginx -o -name manifestos -o -name custodia -o -name registros \) \) -print > "$EV/extras-raiz.txt" || exit 1
: > "$EV/publicos-indevidos.txt"
find "$S/geracoes" -mindepth 1 ! -uid 0 -print >> "$EV/publicos-indevidos.txt" || exit 1
find "$S/geracoes" -type d ! -perm 0755 -print >> "$EV/publicos-indevidos.txt" || exit 1
find "$S/geracoes" -type f -name '*.conf' ! -perm 0600 -print >> "$EV/publicos-indevidos.txt" || exit 1
find "$S/geracoes" -type f -name versao.json ! -perm 0644 -print >> "$EV/publicos-indevidos.txt" || exit 1
find "$S/geracoes" -type f -perm -o=r ! -name versao.json -print >> "$EV/publicos-indevidos.txt" || exit 1
find "$S/geracoes" -type f ! -name '*.conf' ! -name versao.json -print >> "$EV/publicos-indevidos.txt" || exit 1
find "$S/geracoes" -mindepth 1 ! -type d ! -type f -print >> "$EV/publicos-indevidos.txt" || exit 1
find "$S/geracoes" \( -perm -o=w -o -perm -g=w \) -print >> "$EV/publicos-indevidos.txt" || exit 1
find "$S/geracoes" -mindepth 1 -maxdepth 1 -type d -print > "$EV/geracoes-lista.txt" || exit 1
find "$S/geracoes" -type f -name versao.json -print > "$EV/versoes-encontradas.txt" || exit 1
while IFS= read -r v; do
  rel=${v#"$S/geracoes"/}; rotulo=${rel%%/*}
  case "$rel" in "$rotulo/portal/versao.json"|"$rotulo/painel/versao.json") : ;;
    *) echo "$v" >> "$EV/publicos-indevidos.txt" ;;
  esac
done < "$EV/versoes-encontradas.txt"
while IFS= read -r g; do
  for f in "$g/portal/versao.json" "$g/painel/versao.json"; do
    [ -f "$f" ] && [ ! -L "$f" ] && [ "$(stat -c '%u:%g:%a' "$f")" = '0:0:644' ] || { echo "INTERROMPER: versao.json ausente ou com permissão inválida: $f"; exit 1; }
  done
done < "$EV/geracoes-lista.txt"
find "$S/nginx" -mindepth 1 ! \( -type l -name ativa \) -print > "$EV/extras-nginx.txt" || exit 1
for p in "$S/manifestos" "$S/custodia" "$S/registros"; do
  [ "$(stat -c '%u:%g:%a' "$p")" = '0:0:700' ] || { echo "INTERROMPER: diretório sensível $p"; exit 1; }
done
[ "$(stat -c '%u:%g:%a' "$CFG")" = '0:0:600' ] || { echo "INTERROMPER: configuração sensível $CFG"; exit 1; }
for lista in "$EV/extras-raiz.txt" "$EV/publicos-indevidos.txt" "$EV/extras-nginx.txt"; do
  [ ! -s "$lista" ] || { echo "INTERROMPER: divergências em $lista"; cat "$lista"; exit 1; }
done
```

O bloco exige que `extras-raiz.txt`, `publicos-indevidos.txt` e `extras-nginx.txt` fiquem **vazios**. Confere todos os diretórios das gerações em 0755 e de root, todos os `.conf` em 0600, os dois `versao.json` de cada geração em 0644 e a ausência de links ou arquivos inesperados. Sensíveis continuam em 0700 (diretórios) e 0600 (configuração).

Em instalação existente, gerações com modos diferentes dos exigidos **não** são reparadas aqui: veja o runbook v2, seção 5.

**C.3. Unidades do executor e verificação pelo próprio executor** (`--op estado`, com o pacote fechado já instalado).

As unidades vêm dos modelos `deploy/hml/nginx/systemd/` renderizados por `renderizarUnidadesExecutor` (recusa qualquer desvio) para o usuário do agente (`AGENTE`; na HML, `safework-deploy`, sem outros membros no grupo). `D` é a árvore `deploy/` do commit aprovado (cópia de instalação, dono root). O socket é local (AF_UNIX), sem porta de rede.

```sh
set -eu
AGENTE=safework-deploy
D=/caminho/da/copia/do/commit/aprovado
[ -z "$(getent group "$AGENTE" | cut -d: -f4)" ] || { echo "INTERROMPER: grupo do agente com outros membros"; exit 1; }
GID_AGENTE=$(getent group "$AGENTE" | cut -d: -f3)
[ -n "$GID_AGENTE" ] && [ "$(getent passwd | awk -F: -v g="$GID_AGENTE" '$4 == g { print $1 }')" = "$AGENTE" ] || { echo "INTERROMPER: outro usuário com o grupo do agente como primário"; exit 1; }
/usr/bin/node -e '
const IN = require(process.argv[1] + "/deploy/hml/nginx/instalacao-executor.js"); const fs = require("fs");
const r = IN.renderizarUnidadesExecutor({ socket: fs.readFileSync(process.argv[1] + "/" + IN.UNIDADE_SOCKET_MODELO, "utf8"), servico: fs.readFileSync(process.argv[1] + "/" + IN.UNIDADE_SERVICO_MODELO, "utf8") }, process.argv[2]);
fs.writeFileSync("/etc/systemd/system/safework-executor-nginx.socket", r.socket, { mode: 0o644, flag: "wx" });
fs.writeFileSync("/etc/systemd/system/safework-executor-nginx@.service", r.servico, { mode: 0o644, flag: "wx" });' "$D" "$AGENTE"
systemctl daemon-reload
systemctl enable --now safework-executor-nginx.socket
stat -c '%U:%G %a %F' /run/safework-executor-nginx /run/safework-executor-nginx/executor.sock > "$EV/socket.txt"
[ "$(cat "$EV/socket.txt")" = "root:root 755 directory
root:$AGENTE 660 socket" ] || { echo "INTERROMPER: dono ou modo do socket"; exit 1; }
[ -z "$(ls /etc/sudoers.d | grep -i executor || true)" ] || { echo "INTERROMPER: regra de sudoers do executor presente"; exit 1; }

L=/opt/safework/executor-nginx/deploy/hml/nginx/lancador-executor.sh
ESPERADO='{"ok":false,"codigo":"EXECUTOR_NGINX_NAO_HOMOLOGADO"}'
if (cd /tmp && "$L" --op estado) > "$EV/op-estado.json" 2> "$EV/op-estado.err"; then
  echo "INTERROMPER: executor aceitou operação real"; exit 1
else codigo=$?; fi
[ "$codigo" -eq 1 ] && [ "$(cat "$EV/op-estado.json")" = "$ESPERADO" ] && [ ! -s "$EV/op-estado.err" ] || { echo "INTERROMPER: resposta do executor divergente"; exit 1; }
if (cd /tmp && sudo -u "$AGENTE" env -i /usr/bin/node "$D/deploy/hml/nginx/ponte-executor.js" /run/safework-executor-nginx/executor.sock --op estado < /dev/null) > "$EV/op-estado-agente.json" 2> "$EV/op-estado-agente.err"; then
  echo "INTERROMPER: executor aceitou operação pelo agente"; exit 1
else codigo=$?; fi
[ "$codigo" -eq 1 ] && [ "$(cat "$EV/op-estado-agente.json")" = "$ESPERADO" ] && [ ! -s "$EV/op-estado-agente.err" ] || { echo "INTERROMPER: resposta pelo agente divergente"; exit 1; }
cat "$EV/op-estado.json" "$EV/op-estado-agente.json"
```

O `principal` confere a configuração e a cadeia (`lerConfig`) **antes** da homologação. A resposta esperada comprova **somente** a aceitação dessas verificações anteriores ao bloqueio: `--op estado` não é executado e a integridade das gerações existentes não é comprovada por essa resposta. A seção C.2 confere seus modos; a integridade do conteúdo é comprovada pelo fluxo próprio de publicação.

| Resposta | Significado |
|---|---|
| `{"ok":false,"codigo":"EXECUTOR_NGINX_NAO_HOMOLOGADO"}` | **esperado**: configuração e cadeia **aceitas**, execução real corretamente bloqueada. O pacote oficial traz `HOMOLOGACAO_APROVADA = 'HML-AWS-P4-9a24a23-20261207'` (homologação P4 da HML); na instalação, `homologacao` da configuração root fica com um valor provisório diferente (por exemplo `PENDENTE-ATIVACAO`), e a identidade aprovada só entra nela na ativação, com autorização própria |
| `CONFIG_NAO_PRIVILEGIADA`, `CONFIG_INVALIDA` ou `GERACAO_INACESSIVEL_AO_NGINX` | divergência de instalação: interromper (seção D) |
| `PACOTE_NAO_PROTEGIDO`, `PACOTE_DIVERGENTE` ou `EXECUTOR_SEM_PRIVILEGIO` | problema do pacote ou do usuário, fora deste procedimento: interromper |
| `{"ok":true,…}` | só possível com uma homologação aprovada no código e igual à configuração. Numa instalação nova sem o link `ativa`, `estado` não tem geração para ler: a criação da geração inicial é etapa própria |

O segundo comando do bloco passa pelo usuário do agente, pela ponte e pelo socket da unidade (instância root com `ExecStart` fixo), exigindo o mesmo código de saída e o mesmo JSON. Outro usuário não conecta (socket 0660, `root:<agente>`). Nenhum `tee` mascara recusas.

**C.4. Evidência:**

```sh
set -eu
(cd "$EV" && sha256sum * > SHA256SUMS) || exit 1
```

Copie `$EV` para `03-evidencias/<rodada>/`.

## D. Critérios de interrupção e recuperação

**Interrompa imediatamente, sem corrigir, quando:**

- algum caminho que deveria ser novo já existe (A.1, A.3);
- há qualquer link na cadeia ou nos caminhos (A.1, B, C.1);
- dono, modo ou tipo divergem da tabela (B, C.2);
- algum ancestral não tem travessia (C.1);
- algum arquivo de C.2 não está vazio;
- `--op estado` responde algo diferente do esperado (C.3);
- algum comando falha.

**Recuperação:**

- **Instalação nova interrompida em A.2 ou A.3:** remova **somente** o que esta execução criou, do mais interno para o mais externo, com `rmdir` (que só remove diretório vazio), e a configuração recém-gravada (`rm "$CFG"`, só se A.3 a criou nesta execução). Nunca use `rm -r`. Um `rmdir` que falhe indica conteúdo inesperado: pare.
- **Instalação existente:** nada foi alterado. A divergência registrada segue para decisão.
  - Uma correção, quando autorizada, é manual, **um diretório por vez**, com `stat` antes e depois na evidência (por exemplo, `install -d -m 0755 "$S/geracoes"` aplicado só a esse diretório), e nunca recursiva.
  - Gerações, travas e marcadores são tratados só pelo runbook v2.
- **Divergência dentro de gerações, `.trava-executor`, `.estado-incerto` ou bloqueio do agente:** runbook v2, seções 2 a 5. Este procedimento nunca os remove.

## Compatibilidade

- **Runbook v2** (recuperação manual): os caminhos e modos são os mesmos.
  - A seção 5.2 do runbook (conferência de `geracoes` e ancestrais) corresponde às seções B e C.1 daqui.
  - A ordem de liberação de bloqueios continua sendo a do runbook.
- **Executor:** `lerConfig` aplica as mesmas regras (`exigirPrivilegiado` e `exigirTravessiaDoNginx`); C.3 comprova apenas essas verificações prévias ao bloqueio de homologação, sem executar `--op estado`.
- **Gerações:** `ativacao-csp.js` (`prepararGeracao`/`conferirGeracao`) fixa e confere os modos das gerações e recusa `geracoes` sem travessia ou gravável por grupo ou outros.
