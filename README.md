# Инструкция по установке AI Context Agent

## Шаг 1: Подготовьте окружение

Убедитесь, что у вас установлены:
- Node.js (версия 16 или выше)
- npm
- VS Code
- vsce (VS Code Extension Manager): `npm install -g @vscode/vsce`

## Шаг 2: Создайте структуру проекта

Создайте папку для расширения и скопируйте все файлы в следующую структуру:

```
ai-context-agent/
├── src/
│   ├── extension.ts
│   ├── fileTreeProvider.ts
│   ├── geminiService.ts
│   └── webviewProvider.ts
├── package.json
├── tsconfig.json
├── .gitignore
├── icon.svg (базовая иконка)
├── icon.png (конвертируйте SVG в PNG 128x128)
├── README.md
└── INSTALL.md
```

**Важно**: Конвертируйте `icon.svg` в `icon.png` размером 128x128 пикселей. Можете использовать любой онлайн конвертер или графический редактор.

## Шаг 3: Установите зависимости

```bash
cd ai-context-agent
npm install
```

## Шаг 4: Скомпилируйте TypeScript

```bash
npm run compile
```

## Шаг 5: Упакуйте расширение

```bash
npm run package
```

Это создаст файл `ai-context-agent-0.0.1.vsix`

## Шаг 6: Установите расширение в VS Code

### Метод 1: Через командную строку
```bash
code --install-extension ai-context-agent-0.0.1.vsix
```

### Метод 2: Через VS Code UI
1. Откройте VS Code
2. Перейдите в Extensions (Ctrl+Shift+X)
3. Нажмите на три точки (...) в правом верхнем углу
4. Выберите "Install from VSIX..."
5. Выберите файл `ai-context-agent-0.0.1.vsix`

## Шаг 7: Настройте API ключ

1. Откройте настройки VS Code (Ctrl+,)
2. Найдите "AI Context Agent"
3. Вставьте ваш Gemini API ключ в поле "Gemini Api Key"

## Шаг 8: Перезапустите VS Code

После установки и настройки перезапустите VS Code.

## Использование

1. Откройте проект в VS Code
2. Нажмите на иконку робота в Activity Bar (левая панель)
3. Выберите файлы для контекста в дереве "Context Files"
4. В панели "AI Agent Chat" выберите тип промпта
5. Напишите задание и нажмите Send

## Горячие клавиши

- `Ctrl+Shift+A` (Cmd+Shift+A на Mac) - открыть панель агента

## Troubleshooting

### Расширение не загружается
- Проверьте, что все файлы скомпилированы: `npm run compile`
- Проверьте консоль разработчика: Help → Toggle Developer Tools

### API ошибки
- Убедитесь, что API ключ Gemini корректный
- Проверьте интернет соединение
- Проверьте квоты API в Google AI Studio

### Файлы не отображаются
- Нажмите кнопку "Refresh Files"
- Проверьте настройки исключения файлов
- Убедитесь, что папка открыта как workspace

## Разработка

Для разработки расширения:

```bash
# Запуск в режиме разработки
npm run watch

# Затем нажмите F5 в VS Code для запуска Extension Development Host
```