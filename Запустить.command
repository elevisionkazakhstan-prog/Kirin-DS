#!/bin/bash
# Elevision Sales System. Двойной щелчок в Finder запускает систему на Mac.
cd "$(dirname "$0")" || exit 1
echo "Elevision Sales System"
echo
if ! command -v node >/dev/null 2>&1; then
  echo "Не найден Node.js. Установите его с https://nodejs.org (кнопка LTS), затем запустите этот файл снова."
  read -r -p "Нажмите Enter, чтобы закрыть"; exit 1
fi
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Node.js слишком старый ($(node -v)). Нужна версия 20 или новее: https://nodejs.org (кнопка LTS)."
  read -r -p "Нажмите Enter, чтобы закрыть"; exit 1
fi
if [ ! -d node_modules ]; then
  echo "Первый запуск: устанавливаю компоненты (1–2 минуты)…"
  npm install || { read -r -p "Установка не удалась. Проверьте интернет и нажмите Enter"; exit 1; }
fi
[ -f .env ] || npm run setup
( sleep 3; open "http://localhost:3000" ) &
echo
echo "Панель откроется в браузере: http://localhost:3000"
echo "Пока это окно открыто, система работает. Чтобы остановить, закройте окно или нажмите Ctrl+C."
echo
npm start
read -r -p "Система остановлена. Нажмите Enter, чтобы закрыть"
