#!/usr/bin/env bash
# Instala, só para o usuário (sem sudo), o que o build do APK precisa (Fase 2, marco 2.1):
#   - JDK 17 (Eclipse Temurin) em ~/.local/jdk-17
#   - Android SDK em ~/.local/android: cmdline-tools, platform-tools, platforms;android-35, build-tools;35.0.0
# Rodar este script ACEITA as licenças do Android SDK (decisão do dono da máquina).
# Idempotente: pode rodar de novo.
set -euo pipefail

JDK_DIR="$HOME/.local/jdk-17"
SDK="$HOME/.local/android"
CMDLINE_URL="https://dl.google.com/android/repository/commandlinetools-linux-13114758_latest.zip"
JDK_URL="https://api.adoptium.net/v3/binary/latest/17/ga/linux/x64/jdk/hotspot/normal/eclipse"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if [ ! -x "$JDK_DIR/bin/java" ]; then
  echo "» baixando JDK 17…"
  curl -fsSL "$JDK_URL" -o "$TMP/jdk.tar.gz"
  mkdir -p "$JDK_DIR"
  tar -xzf "$TMP/jdk.tar.gz" -C "$JDK_DIR" --strip-components=1
fi
export JAVA_HOME="$JDK_DIR"
export PATH="$JAVA_HOME/bin:$PATH"
java -version 2>&1 | head -1

if [ ! -x "$SDK/cmdline-tools/latest/bin/sdkmanager" ]; then
  echo "» baixando Android cmdline-tools…"
  curl -fsSL "$CMDLINE_URL" -o "$TMP/cmdline.zip"
  # Sem unzip na máquina: extrai com Python preservando as permissões de execução.
  python3 -I - "$TMP/cmdline.zip" "$TMP/x" <<'EOF'
import sys, zipfile, os
z = zipfile.ZipFile(sys.argv[1])
for i in z.infolist():
    p = z.extract(i, sys.argv[2])
    mode = (i.external_attr >> 16) & 0o777
    if mode: os.chmod(p, mode)
EOF
  mkdir -p "$SDK/cmdline-tools"
  rm -rf "$SDK/cmdline-tools/latest"
  mv "$TMP/x/cmdline-tools" "$SDK/cmdline-tools/latest"
fi

SDKM="$SDK/cmdline-tools/latest/bin/sdkmanager"
echo "» aceitando licenças e instalando pacotes do SDK…"
(yes || true) | "$SDKM" --sdk_root="$SDK" --licenses >/dev/null || true
"$SDKM" --sdk_root="$SDK" "platform-tools" "platforms;android-35" "build-tools;35.0.0" | tail -2

echo
echo "Pronto. Variáveis para o build:"
echo "  export JAVA_HOME=$JDK_DIR"
echo "  export ANDROID_HOME=$SDK"
