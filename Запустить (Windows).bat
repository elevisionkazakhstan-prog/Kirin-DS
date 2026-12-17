@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Elevision Sales System
where node >nul 2>nul || (echo Не найден Node.js. Установите его с https://nodejs.org ^(кнопка LTS^), затем запустите этот файл снова. & pause & exit /b 1)
if not exist node_modules (
  echo Первый запуск: устанавливаю компоненты, 1-2 минуты...
  call npm install || (echo Установка не удалась. & pause & exit /b 1)
)
if not exist .env call npm run setup
start "" http://localhost:3000
echo Пока это окно открыто, система работает.
call npm start
pause
