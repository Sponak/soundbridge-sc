Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
appExe = dir & "\src-tauri\target\release\soundbridge.exe"
sh.CurrentDirectory = dir
sh.Run """" & appExe & """", 0, False
