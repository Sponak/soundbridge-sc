@echo off
chcp 65001 >nul
powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $s = $ws.CreateShortcut([Environment]::GetFolderPath('Desktop') + '\SoundBridge 2027.lnk'); $s.TargetPath = '%~dp0node_modules\electron\dist\electron.exe'; $s.Arguments = '\"%~dp0\"'; $s.WorkingDirectory = '%~dp0'; $s.IconLocation = '%~dp0assets\icon.ico'; $s.Description = 'SoundBridge 2027 — SoundCloud и Телефон в наушники ПК'; $s.Save()"
echo Ярлык SoundBridge 2027 создан на рабочем столе!
timeout /t 2 >nul
