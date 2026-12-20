!macro customInstall
  # A manual uninstall followed by reinstall is a fresh install. Leave an
  # app-local marker so Electron can clear any database left by older installers.
  ${ifNot} ${isUpdated}
    CreateDirectory "$INSTDIR\resources"
    FileOpen $0 "$INSTDIR\resources\tijori-fresh-install.marker" w
    FileWrite $0 "fresh"
    FileClose $0
  ${endIf}
!macroend

!macro customUnInstall
  # Preserve the user's database when this uninstaller is running for an upgrade.
  # A regular uninstall removes Electron's per-user app data, including tijori.db.
  ${ifNot} ${isUpdated}
    ${if} $installMode == "all"
      SetShellVarContext current
    ${endIf}
    RMDir /r "$APPDATA\${APP_FILENAME}"
    !ifdef APP_PRODUCT_FILENAME
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}"
    !endif
    !ifdef APP_PACKAGE_NAME
      RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
    !endif
    ${if} $installMode == "all"
      SetShellVarContext all
    ${endIf}
  ${endIf}
!macroend
