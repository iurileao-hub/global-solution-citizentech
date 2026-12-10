#!/usr/bin/env bash
# Publica os nomes de lugar do CNEFE (dados/processados/blocos_web/lugares, gerados por scripts/exportar_lugares.py)
# no segundo site do Pages, iurileao-hub/escola-em-pauta-lugares (branch main, raiz). Separado do site principal
# porque, juntos, passavam de 1 GB e a publicação travava (10/12/2026). O modo Secretaria busca daqui.
set -euo pipefail
raiz=$(git rev-parse --show-toplevel)
origem="$raiz/dados/processados/blocos_web/lugares"
[ -f "$origem/indice.json" ] || { echo "sem $origem/indice.json: rode scripts/exportar_lugares.py" >&2; exit 1; }
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git clone -q --depth 1 https://github.com/iurileao-hub/escola-em-pauta-lugares.git "$tmp"
rsync -a --delete --exclude .git --exclude README.md --exclude .nojekyll "$origem/" "$tmp/"
git -C "$tmp" add -A
if git -C "$tmp" diff --cached --quiet; then echo "nada mudou nos nomes de lugar"; exit 0; fi
git -C "$tmp" commit -q -m "Nomes de lugar gerados em $(date +%F)"
git -C "$tmp" push -q origin main
echo "enviado; o Pages publica a branch main em alguns minutos"
