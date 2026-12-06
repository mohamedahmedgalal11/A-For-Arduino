@echo off
rem Makes the bot start by itself, in the background, every time Windows starts.
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
> "%STARTUP%\meedo-sound-sticker-bot.vbs" echo CreateObject("WScript.Shell").Run "cmd /c """"%~dp0start.bat"" background""", 0, False
echo Done: the bot will start by itself (in the background) when Windows starts.
echo To turn this off, double-click autostart-off.bat
pause
