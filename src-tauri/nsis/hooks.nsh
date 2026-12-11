; 安装完成后在桌面放一个快捷方式，卸载时删掉。
!macro NSIS_HOOK_POSTINSTALL
  CreateShortcut "$DESKTOP\Desk.lnk" "$INSTDIR\x-desk.exe"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  Delete "$DESKTOP\Desk.lnk"
!macroend
