; 卸载时清理开机启动相关注册表项；账本数据目录按 deleteAppDataOnUninstall:false 保留。
!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "小账本"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "小账本"
!macroend