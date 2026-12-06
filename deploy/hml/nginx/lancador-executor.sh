#!/bin/sh
# P1, correção bloqueante 1 — lançador root do auxiliar do Nginx. É o ÚNICO comando permitido ao agente no sudoers.
# Antes de iniciar o Node, confere a cadeia inteira: pacote fechado (lista exata e SHA-256 do manifesto), dono e
# permissões de cada arquivo, diretório e ancestral até a raiz (sem escrita de grupo/outros, sem links), manifesto e
# binários. Só então executa o auxiliar com ambiente vazio (env -i): NODE_OPTIONS, NODE_PATH e credenciais herdadas
# não chegam ao Node. As credenciais temporárias seguem apenas pelo stdin. Qualquer divergência: recusa, sem Node.
set -eu
PATH=/usr/bin:/bin
umask 077

# --- constantes ---
RAIZ_CONFIAVEL='/opt/safework'
PACOTE='/opt/safework/executor-nginx'
MANIFESTO='/opt/safework/executor-nginx.sha256'
AUXILIAR='deploy/hml/nginx/executor-privilegiado.js'
NODE='/usr/bin/node'
ENV_BIN='/usr/bin/env'
STAT='/usr/bin/stat'
SHA256SUM='/usr/bin/sha256sum'
FIND='/usr/bin/find'
UID_EXECUCAO='0'
UIDS_SISTEMA='0'
# --- fim das constantes ---

falhar() { printf '{"ok":false,"codigo":"%s"}\n' "$1"; exit 1; }

# Caminho sem link, do dono permitido e sem escrita de grupo/outros.
protegido() { # caminho donos
  [ ! -L "$1" ] || falhar PACOTE_NAO_PROTEGIDO
  [ -e "$1" ] || falhar PACOTE_NAO_PROTEGIDO
  info=$("$STAT" -c '%u %a' "$1") || falhar PACOTE_NAO_PROTEGIDO
  dono=${info% *}; modo=${info#* }
  case " $2 " in *" $dono "*) ;; *) falhar PACOTE_NAO_PROTEGIDO ;; esac
  case "$modo" in *[2367]? | *[2367]) falhar PACOTE_NAO_PROTEGIDO ;; esac
}
# O próprio caminho e todos os ancestrais: até a raiz confiável, do UID de execução; acima dela, do sistema.
cadeia() { # caminho
  p=$1
  while :; do
    case "$p" in
      "$RAIZ_CONFIAVEL" | "$RAIZ_CONFIAVEL"/*) protegido "$p" "$UID_EXECUCAO" ;;
      *) protegido "$p" "$UIDS_SISTEMA" ;;
    esac
    [ "$p" = / ] && break
    p=$(dirname "$p")
  done
}
sistema() { # binário fora da raiz confiável: ele e os ancestrais do sistema
  p=$1
  while :; do protegido "$p" "$UIDS_SISTEMA"; [ "$p" = / ] && break; p=$(dirname "$p"); done
}

[ "$(id -u)" = "$UID_EXECUCAO" ] || falhar EXECUTOR_SEM_PRIVILEGIO
cadeia "$PACOTE"
cadeia "$MANIFESTO"
[ -f "$MANIFESTO" ] || falhar PACOTE_NAO_PROTEGIDO
for b in "$NODE" "$ENV_BIN" "$STAT" "$SHA256SUM" "$FIND"; do sistema "$b"; done

# Nada além de diretórios e arquivos regulares; cada entrada protegida.
estranhos=$(cd "$PACOTE" && "$FIND" . -mindepth 1 ! -type d ! -type f -print)
[ -z "$estranhos" ] || falhar PACOTE_NAO_PROTEGIDO
entradas=$(cd "$PACOTE" && "$FIND" . -mindepth 1 -print)
for e in $entradas; do protegido "$PACOTE/${e#./}" "$UID_EXECUCAO"; done

# Lista exata e conteúdo do manifesto.
lista=$(cd "$PACOTE" && "$FIND" . -type f -print | sed 's#^\./##' | LC_ALL=C sort)
esperada=$(sed -n 's/^[0-9a-f]\{64\}  //p' "$MANIFESTO" | LC_ALL=C sort)
[ "$(grep -c . "$MANIFESTO")" = "$(printf '%s\n' "$esperada" | grep -c .)" ] || falhar PACOTE_DIVERGENTE
[ "$lista" = "$esperada" ] || falhar PACOTE_DIVERGENTE
(cd "$PACOTE" && "$SHA256SUM" -c --status "$MANIFESTO") || falhar PACOTE_DIVERGENTE

exec "$ENV_BIN" -i "$NODE" "$PACOTE/$AUXILIAR" "$@"
