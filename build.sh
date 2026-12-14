#!/bin/bash
# Compila "YT AdBlock.app" (app + extensão do Safari) usando só as Command Line Tools.
# Não precisa do Xcode.
#
#   ./build.sh            -> gera build/YT AdBlock.app
#   ./build.sh --install  -> também copia para ~/Applications e abre o app
set -euo pipefail
cd "$(dirname "$0")"

APP_NAME="YT AdBlock"
BUILD="build"
APP="$BUILD/$APP_NAME.app"
APPEX="$APP/Contents/PlugIns/$APP_NAME Extension.appex"
MIN_OS="13.0"
SDK="$(xcrun --show-sdk-path)"
ARCHS=(arm64 x86_64)

step() { printf '\n\033[1;31m▸\033[0m %s\n' "$1"; }

step "Limpando build anterior"
rm -rf "$BUILD"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" \
         "$APPEX/Contents/MacOS" "$APPEX/Contents/Resources"

STAMP="$(date +%Y%m%d%H%M%S)"
VERSION="$(/usr/bin/python3 -c 'import json; print(json.load(open("extension/manifest.json"))["version"])')"

step "Ícone do app"
# Os ícones da extensão ficam versionados em extension/icons; aqui só o .icns do app, e só se o
# Pillow estiver instalado (sem ele, o app fica com o ícone genérico — a extensão não muda).
if python3 -c "import PIL" 2>/dev/null; then
  python3 tools/make_icons.py --iconset-only
  iconutil -c icns "$BUILD/AppIcon.iconset" -o "$APP/Contents/Resources/AppIcon.icns"
else
  echo "   (Pillow não instalado: pulando o ícone do app — pip3 install Pillow)"
fi

compile() { # compile <saída> <módulo> <extra flags...> -- <fontes...>
  local out="$1" module="$2"; shift 2
  local flags=() srcs=()
  while [[ $# -gt 0 && "$1" != "--" ]]; do flags+=("$1"); shift; done
  shift
  srcs=("$@")
  local slices=()
  for arch in "${ARCHS[@]}"; do
    local slice="$BUILD/obj/$module-$arch"
    mkdir -p "$BUILD/obj"
    swiftc -O -swift-version 5 -sdk "$SDK" -target "$arch-apple-macos$MIN_OS" \
      -module-name "$module" "${flags[@]}" -o "$slice" "${srcs[@]}"
    slices+=("$slice")
  done
  lipo -create "${slices[@]}" -output "$out"
}

step "Compilando a extensão (appex)"
compile "$APPEX/Contents/MacOS/YTAdBlockExtension" YTAdBlockExtension \
  -parse-as-library -application-extension \
  -framework Foundation -framework SafariServices \
  -Xlinker -e -Xlinker _NSExtensionMain \
  -- native/Extension/SafariWebExtensionHandler.swift

step "Compilando o app"
compile "$APP/Contents/MacOS/YTAdBlock" YTAdBlock \
  -framework Cocoa -framework SafariServices \
  -- native/App/main.swift

step "Copiando arquivos"
cp native/App/Info.plist "$APP/Contents/Info.plist"
cp native/Extension/Info.plist "$APPEX/Contents/Info.plist"
# Versão única: a do manifest.json; o número do build é o carimbo de data/hora.
for plist in "$APP/Contents/Info.plist" "$APPEX/Contents/Info.plist"; do
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" -c "Set :CFBundleVersion $STAMP" "$plist"
done
printf 'APPL????' > "$APP/Contents/PkgInfo"
# A Web Extension fica na raiz de Resources do .appex (manifest.json incluso)
rsync -a --exclude '.DS_Store' --exclude '_metadata' extension/ "$APPEX/Contents/Resources/"

# O Safari guarda em memória as páginas da extensão pelo endereço e, sem reiniciar, continua
# mostrando o popup antigo. Um nome novo a cada build garante que ele carregue o novo.
RES="$APPEX/Contents/Resources"
mv "$RES/popup" "$RES/popup-$STAMP"
mv "$RES/background.js" "$RES/background-$STAMP.js"
/usr/bin/sed -i '' -e "s#\"popup/popup.html\"#\"popup-$STAMP/popup.html\"#" \
  -e "s#\"background.js\"#\"background-$STAMP.js\"#" "$RES/manifest.json"
# Só no Safari: permissão para mandar o diagnóstico ao app nativo (no Chrome geraria aviso à toa).
/usr/bin/python3 - "$RES/manifest.json" <<'PY'
import json, sys
path = sys.argv[1]
m = json.load(open(path))
if "nativeMessaging" not in m["permissions"]:
    m["permissions"].append("nativeMessaging")
open(path, "w").write(json.dumps(m, ensure_ascii=False, indent=2) + "\n")
PY

# Usa um certificado "Apple Development" (conta Apple gratuita via Xcode) se existir;
# senão assina localmente (ad-hoc), o que exige "Permitir extensões sem assinatura".
IDENTITY="${SIGN_IDENTITY:-$(security find-identity -v -p codesigning 2>/dev/null \
  | awk -F'"' '/Apple Development|Developer ID Application/ {print $2; exit}')}"
IDENTITY="${IDENTITY:--}"
if [[ "$IDENTITY" == "-" ]]; then
  step "Assinando (ad-hoc — sem certificado Apple)"
else
  step "Assinando com: $IDENTITY"
fi
codesign --force --sign "$IDENTITY" --timestamp=none \
  --entitlements native/Extension/Extension.entitlements "$APPEX"
codesign --force --sign "$IDENTITY" --timestamp=none \
  --entitlements native/App/App.entitlements "$APP"
codesign --verify --deep --strict "$APP"
rm -rf "$BUILD/obj" "$BUILD/AppIcon.iconset"

echo
echo "✅ Pronto: $APP (versão $VERSION, build $STAMP)"

if [[ "${1:-}" == "--install" ]]; then
  DEST="$HOME/Applications"
  step "Instalando em $DEST"
  mkdir -p "$DEST"
  pkill -x YTAdBlock 2>/dev/null || true
  rm -rf "$DEST/$APP_NAME.app"
  cp -R "$APP" "$DEST/"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$DEST/$APP_NAME.app" || true
  pluginkit -a "$DEST/$APP_NAME.app/Contents/PlugIns/$APP_NAME Extension.appex" || true
  # Abre o app escondido só para o Safari registrar a extensão, e fecha em seguida.
  open -g -j "$DEST/$APP_NAME.app"
  sleep 2
  osascript -e 'tell application id "local.ytadblock" to quit' >/dev/null 2>&1 || pkill -x YTAdBlock || true
  echo "✅ Instalado em $DEST/$APP_NAME.app (o app não precisa ficar aberto)"
  echo "ℹ️  Recarregue as abas do YouTube que já estavam abertas (⌘R) para usar a versão nova."
fi
