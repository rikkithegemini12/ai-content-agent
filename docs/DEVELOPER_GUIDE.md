# Руководство разработчика AI Context Agent

Добро пожаловать в AI Context Agent! Этот документ поможет вам понять архитектуру проекта, его ключевые компоненты и то, как вы можете его расширять.

## 1. Обзор проекта

**AI Context Agent** — это расширение для VS Code, предназначенное для взаимодействия с языковыми моделями Google Gemini. Его ключевая особенность — возможность гибко управлять контекстом, передаваемым модели (выборочные файлы, структура проекта), и настраивать поведение агента с помощью кастомных ролей и системных промптов.

Цель проекта — создать мощного и легко настраиваемого ИИ-ассистента для решения широкого круга задач разработки, от написания кода до рефакторинга и анализа.

## 2. Архитектура

Проект построен на принципах разделения ответственности (Separation of Concerns), что делает его модульным и расширяемым. Основная логика разделена на несколько независимых сервисов, которыми управляет центральный оркестратор.

```mermaid
graph TD
    subgraph "UI Layer"
        WebviewUI["Webview UI (HTML/JS)"]
    end

    subgraph "VSCode Extension (компоненты)"
        WebviewUI --> WP["WebviewProvider (UI-контроллер)"]
        WP --> AO["AgentOrchestrator (Главный дирижер)"]
        
        subgraph "Core Services"
            style Core fill:#ccffcc,stroke:#333
            AO --> PB["PromptBuilderService"]
            AO --> FTP["FileTreeProvider"]
            AO --> AE["ActionExecutor"]
            AO --> GS_Factory{"IGeminiService (API-клиент)"}
        end
        
        PB --"Читает шаблоны"--> PJ["package.json"]
        FTP --> FS["Файловая система"]
        AE --> FS

        subgraph "API Clients"
             GS_Factory --> GS["GeminiService (API Key)"]
             GS_Factory --> GCS["GeminiCliService (gcloud)"]
        end

        GS --> GeminiAPI["Gemini API"]
        GCS --> GeminiAPI
    end
```

-   **AgentOrchestrator** — это "мозг" операции. Он получает запрос от UI и координирует работу всех остальных сервисов для его выполнения.
-   **WebviewProvider** — "глупый" компонент, отвечающий только за рендеринг UI и перенаправление действий пользователя оркестратору.
-   **PromptBuilderService** — отвечает за сборку финального промпта для модели на основе шаблонов из `package.json` и контекста (файлы, запрос пользователя).
-   **IGeminiService** (`GeminiService` / `GeminiCliService`) — "тонкие" клиенты, которые только отправляют готовый запрос к API Gemini.
-   **ActionExecutor** — выполняет локальные действия, предложенные моделью (например, чтение/запись файлов, выполнение команд).
-   **FileTreeProvider** — предоставляет информацию о структуре файлов в рабочем пространстве.

## 3. Ключевые компоненты

### `src/agentOrchestrator.ts`
-   **Класс:** `AgentOrchestrator`
-   **Отвественность:** Управляет полным жизненным циклом одного запроса.
-   **Логика:**
    1.  Получает запрос от `WebviewProvider`.
    2.  Собирает контекст (файлы, настройки) с помощью `FileTreeProvider` и `vscode.workspace.configuration`.
    3.  Вызывает `PromptBuilderService` для создания промпта.
    4.  Вызывает `IGeminiService` для отправки запроса модели.
    5.  Парсит JSON-ответ от модели.
    6.  В цикле выполняет каждое действие (`AgentAction`) через `ActionExecutor`.
    7.  Отправляет результаты и статусы обратно в `WebviewProvider` для отображения.

### `src/promptBuilderService.ts`
-   **Класс:** `PromptBuilderService`
-   **Отвественность:** Создание массива сообщений (`ChatMessage[]`) для API.
-   **Логика:**
    1.  Получает контекст (`PromptContext`), включающий шаблон роли, дерево файлов, контент файлов и запрос пользователя.
    2.  Берет шаблон системного промпта из `rolePromptTemplate`.
    3.  Заменяет плейсхолдеры `{file_tree}`, `{file_contents}`, `{user_request}` реальными данными.
    4.  Формирует финальную структуру `ChatMessage[]`.

### `src/actionExecutor.ts`
-   **Класс:** `ActionExecutor`
-   **Отвественность:** Выполнение действий, предложенных моделью.
-   **Логика:**
    -   Содержит метод `execute(action: AgentAction)`, который через `switch` определяет тип действия и выполняет его (чтение/запись файла, запуск команды).
    -   Возвращает результат выполнения в виде строки.

### `src/webviewProvider.ts`
-   **Класс:** `WebviewProvider`
-   **Отвественность:** Управление UI (веб-представлением).
-   **Логика:**
    -   Рендерит HTML, CSS, JS для панели чата.
    -   Принимает события от UI (отправка сообщения, смена настроек) и делегирует их `AgentOrchestrator`.
    -   Предоставляет публичные методы (`postUserMessage`, `updateUIState` и т.д.) для `AgentOrchestrator`, чтобы тот мог обновлять UI.

## 4. Конфигурация

Вся гибкость агента заключается в его конфигурации, которая находится в файле `package.json` в секции `contributes.configuration`.

### Настройка ролей

Вы можете легко добавлять или изменять роли в `aiContextAgent.roles`. Каждая роль — это объект с двумя полями:
-   `prompt`: Системный промпт для модели. **Обязательно используйте плейсхолдеры**, чтобы `PromptBuilderService` мог вставить нужный контекст.
    -   `{file_tree}`: Будет заменено на строковое представление дерева выбранных файлов.
    -   `{file_contents}`: Будет заменено на содержимое выбранных файлов.
    -   `{user_request}`: Будет заменено на финальный запрос пользователя.
-   `temperature`: "Креативность" модели (от 0.0 до 1.0).

**Пример добавления новой роли "рефактора":**
```json
"aiContextAgent.roles": {
  "default": {
    // ... существующие роли
  },
  "refactor": {
    "prompt": "You are a code refactoring expert. Your goal is to improve the provided code according to best practices without changing its functionality. You MUST respond with a single JSON object: `{\"actions\": [{\"type\": \"write_file\", \"payload\": {\"path\": \"...\", \"content\": \"...\"}}]}`. \n\n{file_tree}\n\n{file_contents}\n\n{user_request}",
    "temperature": 0.1
  }
}
```

## 5. Как расширять функциональность

### Добавление нового действия
1.  **Определите действие:** Добавьте новый тип в `AgentAction` в файле `src/interfaces.ts`. Например, `'delete_file'`.
2.  **Реализуйте логику:** Добавьте новый `case` в `switch` внутри метода `ActionExecutor.execute`. Реализуйте там логику удаления файла.
3.  **Обновите промпт:** Расскажите модели о новом действии в системных промптах в `package.json`, чтобы она знала, как его использовать.

### Добавление нового сервиса API
1.  **Создайте класс:** Создайте новый класс, например `AnthropicApiService`, который реализует интерфейс `IGeminiService`.
2.  **Реализуйте `generateResponse`:** Внутри этого метода напишите логику для взаимодействия с API Anthropic.
3.  **Интегрируйте в `extension.ts`:** Добавьте новую опцию в `aiContextAgent.authMethod` и обновите фабрику `updateGeminiService`, чтобы она создавала экземпляр вашего нового сервиса при выборе соответствующей опции.

Этот документ должен стать хорошей отправной точкой для любого нового разработчика.