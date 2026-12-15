#!/usr/bin/env bash
# Gera o pacote para a Google Play (AAB), assinado com a chave de upload.
#   - A chave de upload é a mesma do APK (criada por scripts/build-android.sh em ~/.local/share/ped-grana-android/).
#     Na Play App Signing o Google guarda a chave que assina o app instalado; esta só autentica o envio.
#   - Sai com DISTRIBUTION=play: sem o download do APK (a loja atualiza) e targetSdk exigido pela loja.
#   - Versão: a mesma numeração do APK (0.2.<commits>; versionCode = commits).
# Uso: scripts/build-android-play.sh [pasta-de-saída]   (padrão: ~/.local/share/ped-grana-android/play)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SIGN_DIR="$HOME/.local/share/ped-grana-android"
OUT="${1:-$SIGN_DIR/play}"
export JAVA_HOME="${JAVA_HOME:-$HOME/.local/jdk-17}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/.local/android}"
export PATH="$JAVA_HOME/bin:$PATH"

[ -f "$SIGN_DIR/signing.properties" ] || { echo "Sem chave: rode scripts/build-android.sh uma vez antes."; exit 1; }
umask 077
COUNT="$(git -C "$ROOT" rev-list --count HEAD)"
NAME="0.2.$COUNT"
echo "» compilando o AAB $NAME para a Google Play…"
cd "$ROOT/apps/android"
./gradlew --console=plain -q testReleaseUnitTest bundleRelease \
  -PpedVersionCode="$COUNT" -PpedVersionName="$NAME" -PpedDistribution=play

AAB="app/build/outputs/bundle/release/app-release.aab"
[ -f "$AAB" ] || { echo "AAB não gerado"; exit 1; }
jarsigner -verify "$AAB" >/dev/null || { echo "AAB sem assinatura válida"; exit 1; }
mkdir -p "$OUT"
cp "$AAB" "$OUT/ped-grana-$NAME.aab"
echo "» pronto: $OUT/ped-grana-$NAME.aab ($(stat -c %s "$OUT/ped-grana-$NAME.aab") bytes)"
