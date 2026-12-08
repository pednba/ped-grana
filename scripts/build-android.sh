#!/usr/bin/env bash
# Gera o APK de release assinado e publica em <dataDir>/android/ (servido em Mais › App Android).
#   - A chave de assinatura nasce na primeira execução em ~/.local/share/ped-grana-android/ (fora do repositório,
#     só para o usuário). Sem ela não dá para publicar atualizações por cima do app instalado: guarde uma cópia.
#   - Versão: 0.2.<número de commits>; versionCode = número de commits (sempre cresce).
# Uso: scripts/build-android.sh [dataDir]   (padrão: $PED_DATA_DIR ou ~/.local/share/ped-grana)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="${1:-${PED_DATA_DIR:-$HOME/.local/share/ped-grana}}"
SIGN_DIR="$HOME/.local/share/ped-grana-android"
export JAVA_HOME="${JAVA_HOME:-$HOME/.local/jdk-17}"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/.local/android}"
export PATH="$JAVA_HOME/bin:$PATH"

umask 077
mkdir -p "$SIGN_DIR"
if [ ! -f "$SIGN_DIR/signing.properties" ]; then
  echo "» criando a chave de assinatura (uma vez só)…"
  PASS="$(python3 -I -c 'import secrets; print(secrets.token_urlsafe(32))')"
  keytool -genkeypair -v -keystore "$SIGN_DIR/release.jks" -storetype PKCS12 -alias ped-grana \
    -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=PED Grana" \
    -storepass "$PASS" -keypass "$PASS" >/dev/null 2>&1
  cat > "$SIGN_DIR/signing.properties" <<EOF
storeFile=$SIGN_DIR/release.jks
storePassword=$PASS
keyAlias=ped-grana
keyPassword=$PASS
EOF
fi

COUNT="$(git -C "$ROOT" rev-list --count HEAD)"
NAME="0.2.$COUNT"
echo "» compilando $NAME…"
cd "$ROOT/apps/android"
./gradlew --console=plain -q testReleaseUnitTest assembleRelease -PpedVersionCode="$COUNT" -PpedVersionName="$NAME"

APK="app/build/outputs/apk/release/app-release.apk"
[ -f "$APK" ] || { echo "APK assinado não gerado (confira $SIGN_DIR/signing.properties)"; exit 1; }
"$ANDROID_HOME/build-tools/35.0.0/apksigner" verify "$APK"

OUT="$DATA_DIR/android"
mkdir -p "$OUT"
cp "$APK" "$OUT/ped-grana.apk.tmp"
mv "$OUT/ped-grana.apk.tmp" "$OUT/ped-grana.apk"
SIZE="$(stat -c %s "$OUT/ped-grana.apk")"
SHA="$(sha256sum "$OUT/ped-grana.apk" | cut -d' ' -f1)"
printf '{"versionName":"%s","versionCode":%s,"size":%s,"sha256":"%s","builtAt":"%s"}\n' \
  "$NAME" "$COUNT" "$SIZE" "$SHA" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$OUT/ped-grana.json"
echo "» publicado: $OUT/ped-grana.apk ($NAME, $SIZE bytes, sha256 $SHA)"
