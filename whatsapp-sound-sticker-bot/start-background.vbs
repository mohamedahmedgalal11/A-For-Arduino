' Starts the bot in the background: no window, and it keeps working after you close CMD.
' To stop it, double-click stop.bat. What the bot prints goes to bot.log.
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
CreateObject("WScript.Shell").Run "cmd /c """"" & dir & "\start.bat"" background""", 0, False
