Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
electronExe = dir & "\node_modules\electron\dist\electron.exe"
sh.CurrentDirectory = dir
sh.Run """" & electronExe & """ """ & dir & """", 0, False
