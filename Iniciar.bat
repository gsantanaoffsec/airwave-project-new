@echo off
chcp 65001 >nul
title Airwave
cd /d "%~dp0"
rem Alguns antivírus trocam o certificado dos sites. O Node só aceita o deles se consultar a lista do Windows.
set NODE_USE_SYSTEM_CA=1

node -e "process.exit(parseInt(process.versions.node) >= 22 ? 0 : 1)" >nul 2>nul
if errorlevel 1 (
  echo.
  echo   O Airwave precisa do Node.js 22 ou mais novo.
  echo   Instale a versão LTS em https://nodejs.org e abra este arquivo de novo.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\ws\package.json" (
  echo.
  echo   Preparando o primeiro uso...
  call npm install --omit=dev --no-audit --no-fund --loglevel=error
  if errorlevel 1 (
    echo.
    echo   Não consegui baixar uma parte do app. Confira sua internet e abra este arquivo de novo.
    echo.
    pause
    exit /b 1
  )
)

node servidor\iniciar.js %*
if errorlevel 1 pause
