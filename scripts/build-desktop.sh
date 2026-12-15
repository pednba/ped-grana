#!/usr/bin/env bash
# Monta o app do computador para Windows (zip portátil, sem instalador) e publica em <dataDir>/desktop/.
#   - Não precisa de Windows nem de wine: usa o Electron oficial para win32-x64 e põe o app em resources/app.
#   - O código do app vira um arquivo só (esbuild); só o playwright-core fica em node_modules.
#   - O endereço do servidor vem de PED_SERVER_URL ou de pedServerUrl em ~/.gradle/gradle.properties (o mesmo do
#     APK) e vai no package.json do pacote, nunca no código.
# Uso: scripts/build-desktop.sh [dataDir]   (padrão: $PED_DATA_DIR ou ~/.local/share/ped-grana)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="${1:-${PED_DATA_DIR:-$HOME/.local/share/ped-grana}}"
CACHE="$HOME/.cache/ped-grana-desktop"

SERVER_URL="${PED_SERVER_URL:-}"
if [ -z "$SERVER_URL" ] && [ -f "$HOME/.gradle/gradle.properties" ]; then
  SERVER_URL="$(sed -n 's/^pedServerUrl=//p' "$HOME/.gradle/gradle.properties" | tail -1)"
fi
[ -n "$SERVER_URL" ] || { echo "Defina PED_SERVER_URL (https://…)" >&2; exit 1; }

ELECTRON_VERSION="$(node -p "require('$ROOT/apps/desktop/node_modules/electron/package.json').version")"
PW_VERSION="$(node -p "require('$ROOT/packages/automation/node_modules/playwright-core/package.json').version")"
APP_VERSION="0.3.$(git -C "$ROOT" rev-list --count HEAD)"
ESBUILD="$(ls -d "$ROOT"/node_modules/.pnpm/esbuild@0.2*/node_modules/esbuild/bin/esbuild | sort -V | tail -1)"

mkdir -p "$CACHE"
ZIP="$CACHE/electron-v$ELECTRON_VERSION-win32-x64.zip"
if [ ! -f "$ZIP" ]; then
  echo "» baixando Electron $ELECTRON_VERSION (win32-x64)…"
  curl -fsSL -o "$ZIP.part" "https://github.com/electron/electron/releases/download/v$ELECTRON_VERSION/electron-v$ELECTRON_VERSION-win32-x64.zip"
  curl -fsSL -o "$CACHE/SHASUMS256-$ELECTRON_VERSION.txt" "https://github.com/electron/electron/releases/download/v$ELECTRON_VERSION/SHASUMS256.txt"
  want="$(grep " \*electron-v$ELECTRON_VERSION-win32-x64.zip" "$CACHE/SHASUMS256-$ELECTRON_VERSION.txt" | cut -d' ' -f1)"
  got="$(sha256sum "$ZIP.part" | cut -d' ' -f1)"
  [ -n "$want" ] && [ "$want" = "$got" ] || { echo "checksum do Electron não confere" >&2; rm -f "$ZIP.part"; exit 1; }
  mv "$ZIP.part" "$ZIP"
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
APP="$WORK/app"
mkdir -p "$APP"

echo "» empacotando o código…"
(cd "$ROOT" && pnpm --filter @ped/automation build >/dev/null)
"$ESBUILD" "$ROOT/apps/desktop/src/main.ts" --bundle --platform=node --format=esm --target=node22 \
  --external:electron --external:playwright-core --outfile="$APP/main.js" --log-level=warning
"$ESBUILD" "$ROOT/apps/desktop/src/boot.ts" --bundle --platform=node --format=esm --target=node22 \
  --external:electron --outfile="$APP/boot.js" --log-level=warning
"$ESBUILD" "$ROOT/apps/desktop/src/preload.cts" --bundle --platform=node --format=cjs --target=node22 \
  --external:electron --outfile="$APP/preload.cjs" --log-level=warning
"$ESBUILD" "$ROOT/apps/desktop/src/credentials-preload.cts" --bundle --platform=node --format=cjs --target=node22 \
  --external:electron --outfile="$APP/credentials-preload.cjs" --log-level=warning

node -e '
const [file, version, url, pw] = process.argv.slice(1);
require("fs").writeFileSync(file, JSON.stringify({
  name: "ped-grana-desktop", productName: "PED Grana", version, private: true, type: "module",
  main: "boot.js", pedServerUrl: url, dependencies: { "playwright-core": pw },
}, null, 2));
' "$APP/package.json" "$APP_VERSION" "$SERVER_URL" "$PW_VERSION"
(cd "$APP" && npm install --omit=dev --no-audit --no-fund --ignore-scripts --silent >/dev/null)
rm -f "$APP/package-lock.json"

echo "» nome e ícone no executável…"
RESEDIT_VERSION=3.1.1
TOOLS="$CACHE/tools-resedit-$RESEDIT_VERSION"
if [ ! -d "$TOOLS/node_modules/resedit" ]; then
  mkdir -p "$TOOLS"
  (cd "$TOOLS" && npm install --no-save --no-audit --no-fund --ignore-scripts --silent "resedit@$RESEDIT_VERSION" >/dev/null)
fi
EXE="$WORK/PED Grana.exe"
python3 -I -c 'import sys, zipfile; open(sys.argv[2], "wb").write(zipfile.ZipFile(sys.argv[1]).read("electron.exe"))' "$ZIP" "$EXE"
node "$ROOT/scripts/desktop-exe-meta.mjs" "$EXE" "$APP_VERSION" "$ROOT/apps/web/public/logo.svg" "$WORK/icon.ico" "$TOOLS"

echo "» montando o zip…"
OUT_DIR="$DATA_DIR/desktop"
mkdir -p "$OUT_DIR"
python3 -I - "$ZIP" "$APP" "$OUT_DIR/ped-grana-windows.zip" "$EXE" <<'PY'
import os, sys, zipfile
src, app, out, exe = sys.argv[1:]
top = 'PED Grana/'
tmp = out + '.part'
with zipfile.ZipFile(src) as zin, zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as zout:
    for item in zin.infolist():
        name = item.filename
        if name == 'resources/default_app.asar':
            continue
        if name == 'electron.exe':
            with open(exe, 'rb') as f:
                zout.writestr(zipfile.ZipInfo(top + 'PED Grana.exe', item.date_time), f.read(), zipfile.ZIP_DEFLATED)
            continue
        zout.writestr(zipfile.ZipInfo(top + name, item.date_time), zin.read(name), zipfile.ZIP_DEFLATED)
    for base, _dirs, files in os.walk(app):
        for f in files:
            path = os.path.join(base, f)
            zout.write(path, top + 'resources/app/' + os.path.relpath(path, app).replace(os.sep, '/'))
os.replace(tmp, out)
PY
echo "» publicando a atualização automática…"
# O app instalado baixa daqui (GET /api/device/desktop/update): os mesmos arquivos de resources/app, com o
# SHA-256 de cada um. Troca por rename para o servidor nunca servir manifesto de uma versão e arquivos de outra.
python3 -I - "$APP" "$APP_VERSION" "$ELECTRON_VERSION" <<'PY'
import hashlib, json, os, re, sys
app, version, electron = sys.argv[1:]
files = []
for base, _dirs, names in os.walk(app):
    for name in names:
        path = os.path.join(base, name)
        rel = os.path.relpath(path, app).replace(os.sep, '/')
        if not re.fullmatch(r'([A-Za-z0-9@._+-]+/)*[A-Za-z0-9@._+-]+', rel) or '/../' in '/' + rel + '/':
            sys.exit(f'nome de arquivo fora do padrão da atualização: {rel}')
        with open(path, 'rb') as f:
            data = f.read()
        files.append({'path': rel, 'sha256': hashlib.sha256(data).hexdigest(), 'size': len(data)})
files.sort(key=lambda f: f['path'])
with open(os.path.join(app, 'manifest.json'), 'w') as f:
    json.dump({'version': version, 'electron': electron, 'files': files}, f)
PY
rm -rf "$OUT_DIR/app.new" "$OUT_DIR/app.old"
cp -r "$APP" "$OUT_DIR/app.new"
[ -d "$OUT_DIR/app" ] && mv "$OUT_DIR/app" "$OUT_DIR/app.old"
mv "$OUT_DIR/app.new" "$OUT_DIR/app"
rm -rf "$OUT_DIR/app.old"

# Instalador (.exe): a mesma pasta do zip, instalada por usuário com atalhos e desinstalador. Precisa do
# makensis (NSIS); sem ele, só o zip sai. Extraído só do .deb, sem instalar no sistema:
#   apt-get download nsis nsis-common && for f in nsis*.deb; do dpkg -x "$f" ~/.local/opt/nsis; done
MAKENSIS="${MAKENSIS:-$HOME/.local/opt/nsis/usr/bin/makensis}"
SETUP="$OUT_DIR/ped-grana-setup.exe"
if [ -x "$MAKENSIS" ]; then
  echo "» montando o instalador…"
  STAGE="$WORK/stage"
  mkdir -p "$STAGE"
  python3 -I -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' \
    "$OUT_DIR/ped-grana-windows.zip" "$STAGE"
  NSISDIR="${NSISDIR:-$(dirname "$MAKENSIS")/../share/nsis}" "$MAKENSIS" -V2 \
    -DVERSION="$APP_VERSION" -DICON="$WORK/icon.ico" -DSRC="$STAGE/PED Grana" -DOUT="$SETUP.part" "$ROOT/scripts/desktop-installer.nsi" >/dev/null
  mv "$SETUP.part" "$SETUP"
  sha256sum "$SETUP" | cut -d' ' -f1 > "$SETUP.sha256"
  echo "» instalador: $SETUP ($(du -h "$SETUP" | cut -f1))"
else
  echo "» sem makensis: o instalador .exe não foi montado (só o zip)"
fi

echo "$APP_VERSION" > "$OUT_DIR/version.txt"
sha256sum "$OUT_DIR/ped-grana-windows.zip" | cut -d' ' -f1 > "$OUT_DIR/ped-grana-windows.zip.sha256"
echo "» pronto: $OUT_DIR/ped-grana-windows.zip ($APP_VERSION, $(du -h "$OUT_DIR/ped-grana-windows.zip" | cut -f1))"
