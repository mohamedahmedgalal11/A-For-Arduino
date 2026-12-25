@echo off
rem Starts the bot. Double-click it to run with a window (you need this the first time, to scan the QR).
rem start-background.vbs runs this same file with no window, so the bot keeps working after you close it.
cd /d "%~dp0"
title Meedo Sound Sticker Bot
if not exist node_modules (
  echo Installing packages, please wait...
  call npm.cmd install
)
rem lets the bot send sticker packs (npm install does this too; doing it again is harmless)
node patch-baileys.js >nul 2>&1
rem one bot at a time: stop the one that is already running
if exist bot.pid (
  for /f "usebackq delims=" %%p in ("bot.pid") do taskkill /f /fi "PID eq %%p" /fi "IMAGENAME eq node.exe" >nul 2>&1
)
if "%~1"=="background" (
  if exist bot.log for %%F in (bot.log) do if %%~zF GTR 5000000 move /y bot.log bot.old.log >nul
  node --env-file-if-exists=.env bot.js >> bot.log 2>&1
) else (
  node --env-file-if-exists=.env bot.js
  pause
)
