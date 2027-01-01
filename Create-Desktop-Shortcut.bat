@echo off
chcp 65001 >nul
powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut([Environment]::GetFolderPath('Desktop') + '\SoundBridge.lnk'); $s.TargetPath = '%~dp0src-tauri\target\release\soundbridge.exe'; $s.WorkingDirectory = '%~dp0'; $s.IconLocation = '%~dp0assets\icon.ico'; $s.Description = 'SoundBridge (Rust + Tauri) — SoundCloud Desktop by Krigan'; $s.Save()"
echo Ярлык SoundBridge создан на рабочем столе!
timeout /t 2 >nul
