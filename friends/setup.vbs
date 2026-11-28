Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
ps1 = scriptDir & "\setup.ps1"
shell.Run "powershell -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & ps1 & """", 0, False
