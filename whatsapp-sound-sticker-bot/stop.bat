@echo off
rem Stops the bot (the one in the background, or the one in a window).
cd /d "%~dp0"
if exist bot.pid (
  for /f "usebackq delims=" %%p in ("bot.pid") do taskkill /f /fi "PID eq %%p" /fi "IMAGENAME eq node.exe" >nul 2>&1
  del bot.pid
)
echo The bot is stopped.
timeout /t 3 >nul
