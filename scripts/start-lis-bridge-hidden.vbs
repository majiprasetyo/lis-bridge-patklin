Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
cmdPath = fso.BuildPath(scriptDir, "start-lis-bridge.cmd")
Set shell = CreateObject("WScript.Shell")
shell.Run """" & cmdPath & """", 0, False
