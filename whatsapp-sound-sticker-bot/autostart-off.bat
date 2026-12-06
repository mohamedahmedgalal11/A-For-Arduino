@echo off
rem The bot no longer starts by itself with Windows.
del "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\meedo-sound-sticker-bot.vbs" 2>nul
echo Done: the bot will not start by itself anymore.
pause
