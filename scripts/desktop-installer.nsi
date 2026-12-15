; Instalador do app do computador (Windows), gerado por scripts/build-desktop.sh com o NSIS.
; Instala só para o usuário atual (sem pedir administrador) em %LOCALAPPDATA%\Programs\PED Grana,
; cria atalhos no Menu Iniciar e na Área de Trabalho e registra o desinstalador em "Aplicativos".
; Os dados do app (acesso guardado, configuração, atualizações baixadas) ficam em %APPDATA%\PED Grana
; e não são tocados: nem pela instalação por cima nem pela desinstalação.
; Uso: makensis -DVERSION=0.3.x -DICON=<ícone .ico> -DSRC=<pasta "PED Grana" já montada> -DOUT=<setup.exe> desktop-installer.nsi

Unicode true
SetCompressor /SOLID lzma
RequestExecutionLevel user

!include "MUI2.nsh"

!define APPNAME "PED Grana"
!define EXE "PED Grana.exe"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\PEDGrana"

Name "${APPNAME}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\${APPNAME}"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"
BrandingText "${APPNAME} ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1046 "ProductName" "${APPNAME}"
VIAddVersionKey /LANG=1046 "FileDescription" "Instalador do ${APPNAME}"
VIAddVersionKey /LANG=1046 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1046 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1046 "LegalCopyright" "PED Grana"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Abrir o ${APPNAME} agora"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "PortugueseBR"

; O app aberto trava os arquivos: pede para fechar pela bandeja (Sair), sem matar o processo, porque o
; robô pode estar no meio de uma busca.
!macro WaitClosed
  check:
    nsExec::ExecToStack 'cmd /c tasklist /FI "IMAGENAME eq ${EXE}" /NH'
    Pop $0
    Pop $1
    Push $1
    Push "${EXE}"
    Call ${UN}StrContains
    Pop $3
    StrCmp $3 "" done
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "O ${APPNAME} está aberto. Feche pelo ícone da bandeja (Sair) e clique em Repetir." IDRETRY check
    Abort
  done:
!macroend

; StrContains: devolve a agulha se estiver no texto, ou "" se não estiver.
!macro StrContainsFn UN
Function ${UN}StrContains
  Exch $R1 ; agulha
  Exch
  Exch $R2 ; texto
  Push $R3
  Push $R4
  Push $R5
  StrLen $R3 $R1
  StrCpy $R4 0
  loop:
    StrCpy $R5 $R2 $R3 $R4
    StrCmp $R5 $R1 found
    StrCmp $R5 "" notfound
    IntOp $R4 $R4 + 1
    Goto loop
  found:
    StrCpy $R1 $R5
    Goto end
  notfound:
    StrCpy $R1 ""
  end:
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Exch $R1
FunctionEnd
!macroend
!insertmacro StrContainsFn ""
!insertmacro StrContainsFn "un."

Section "Instalar"
  !define UN ""
  !insertmacro WaitClosed
  !undef UN
  SetOutPath "$INSTDIR"
  ; Por cima de uma versão anterior: tira os arquivos do app antigo para não sobrar nada dele.
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  File /r "${SRC}\*"
  WriteUninstaller "$INSTDIR\Desinstalar.exe"
  CreateShortcut "$SMPROGRAMS\${APPNAME}.lnk" "$INSTDIR\${EXE}"
  CreateShortcut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\${EXE}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "PED Grana"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${EXE}"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Desinstalar.exe"'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  !define UN "un."
  !insertmacro WaitClosed
  !undef UN
  Delete "$SMPROGRAMS\${APPNAME}.lnk"
  Delete "$DESKTOP\${APPNAME}.lnk"
  ; Tira a abertura junto com o Windows que o app registrou (o Electron usa o AppUserModelID como nome).
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APPNAME}"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINST_KEY}"
SectionEnd
