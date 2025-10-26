# Руководство разработчика AI Card Filler

## 1. Обзор проекта

**AI Card Filler** — это консольное приложение на Node.js, предназначенное для автоматического заполнения карточек товаров в формате YAML. Агент анализирует HTML-код страниц товаров, используя "Базу Знаний" из папки `rules/` и генерирует структурированные данные с помощью языковых моделей Google Gemini.

Ключевой особенностью является **цикл самокоррекции**: если модель возвращает невалидный YAML, система сообщает ей об ошибке и просит исправить результат, повторяя попытку до достижения успеха или исчерпания лимита.

## 2. Архитектура

Приложение имеет простую и логичную архитектуру, где каждый компонент выполняет одну четкую функцию. Центральным элементом является `Orchestrator`, который управляет всем процессом.

```mermaid
graph TD
    subgraph "Приложение ai-card-filler (Node.js)"
        Main["main.ts (Точка входа)"]

        subgraph "Фаза 1: Инициализация"
            Main --> DM["DataManager"]
            DM -- "Читает Базу Знаний" --> RulesDir["(Папка) rules/"]
            DM -- "Читает задачи" --> CutsCSV["cuts.csv"]
            DM -- "Читает обработанные" --> OutputCSV["output.csv"]
            DM --> ToDoList["Формирует to_do_list"]
        end

        ToDoList --> Orch["Orchestrator"]

        subgraph "Фаза 2: Основной цикл [для каждого товара]"
            Orch -- "Итерирует по to_do_list" --> Loop{Цикл самокоррекции<br>до MAX_RETRIES}
            
            subgraph "Внутри цикла"
                Loop --> PB["PromptBuilder"]
                PB -- "1. Собирает промпт" --> Prompt["Промпт: База знаний + Товар + Ошибка"]
                Prompt --> GS["IGeminiService"]
                GS -- "2. Вызывает LLM" --> LLM["LLM [Gemini]"]
                LLM -- "3. Вызывает инструмент" --> ToolCall["Вызов save_product_card"]
                ToolCall --> TH["ToolHandler"]
                TH -- "4. Валидирует YAML" --> Validator["YAML Validator"]
                
                Validator -- "Успех" --> SaveSuccess
                subgraph "Действия при успехе"
                    SaveSuccess --> SaveYAML["Сохранение YAML в output/"]
                    SaveSuccess --> UpdateCSVSuccess["Запись 'success' в output.csv"]
                    UpdateCSVSuccess --> NextItem["Переход к след. товару"]
                end

                Validator -- "Ошибка" --> SaveFailure
                 subgraph "Действия при ошибке"
                    SaveFailure --> ErrorMsg["Формирование сообщения об ошибке"]
                    ErrorMsg --> RetryCheck{Попытки < MAX_RETRIES?}
                    RetryCheck -- "Да" --> Loop
                    RetryCheck -- "Нет" --> UpdateCSVFail["Запись 'failure' в output.csv"]
                    UpdateCSVFail --> NextItem
                end
            end
        end
        
        Orch -- "После завершения цикла" --> Phase3
        subgraph "Фаза 3: Завершение"
            Phase3["Вывод итоговой статистики"]
        end
    end
```

## 3. Ключевые компоненты

-   [`src/main.ts`](src/main.ts:1): **Точка входа**. Инициализирует все сервисы (`DataManager`, `PromptBuilderService`, `ToolHandler`, `GeminiService`), определяет, какой метод аутентификации использовать, и запускает `Orchestrator`.

-   [`src/orchestrator.ts`](src/orchestrator.ts:14): **"Мозг" приложения**.
    -   Получает список задач от `DataManager`.
    -   Итерирует по каждой задаче.
    -   Запускает и контролирует цикл самокоррекции (по умолчанию до 3 попыток).
    -   Координирует `PromptBuilder`, `GeminiService` и `ToolHandler`.
    -   Собирает и выводит финальную статистику.

-   [`src/dataManager.ts`](src/dataManager.ts:28): **Менеджер данных**. Отвечает за все операции чтения и записи.
    -   `initialize()`: Основной метод, который загружает базу знаний и формирует список задач.
    -   `loadKnowledgeBase()`: Читает все файлы из папки `rules/` и объединяет их в единый текстовый контекст.
    -   `buildTodoList()`: Читает `cuts.csv` и `output.csv`, чтобы создать список уникальных задач, которые еще не были успешно выполнены.
    -   `logSuccess()` / `logFailure()`: Добавляют строки с результатами в `output.csv`.

-   [`src/promptBuilderService.ts`](src/promptBuilderService.ts:5): **Сборщик промпта**. Динамически создает промпт для LLM на основе базы знаний, данных о текущем товаре и, если это повторная попытка, текста ошибки из предыдущей итерации.

-   [`src/toolHandler.ts`](src/toolHandler.ts:16): **Обработчик инструментов**.
    -   `handleSaveProductCard()`: Вызывается, когда LLM возвращает вызов функции.
    -   Валидирует синтаксис `yaml_content` с помощью библиотеки `js-yaml`.
    -   Сохраняет комментарий (`commentary`) в `main.log`.
    -   В случае успеха сохраняет YAML-файл в папку `output/`.
    -   Возвращает `Orchestrator`-у результат операции (`{success: true}` или `{success: false, error: "..."}`).

-   [`src/geminiService.ts`](src/geminiService.ts:29) и [`src/geminiCliService.ts`](src/geminiCliService.ts:38): **API-клиенты**. Отправляют запросы к API Gemini, используя либо API-ключ, либо учетные данные `gcloud` CLI.

## 4. Поток данных и файлов

-   **Входные данные**:
    -   `rules/`: Каталог с файлами `.md` или `.txt`, формирующими "Базу Знаний". Здесь лежат инструкции и правила для LLM.
    -   `cuts.csv`: CSV-файл со списком товаров для обработки. Должен содержать как минимум столбцы `SKU`, `Class` (категория) и `Cut` (путь к HTML-файлу).

-   **Выходные данные**:
    -   `output/`: В эту папку сохраняются успешно сгенерированные YAML-файлы с именем `{SKU}.yaml`.
    -   `output.csv`: Лог всех выполненных задач. Для каждой задачи записывается `SKU`, `status` ('success' или 'failure'), путь к YAML-файлу и текст последней ошибки.
    -   `main.log`: Общий лог, куда записываются необязательные комментарии от LLM.

## 5. Как расширять функциональность

-   **Добавить новые правила для LLM**: Просто добавьте новый текстовый файл в папку `rules/`. `DataManager` автоматически подхватит его при следующем запуске.

-   **Изменить логику валидации**: Если кроме синтаксиса YAML нужно проверять наличие определенных полей, эту логику следует добавить в метод `handleSaveProductCard` в файле [`src/toolHandler.ts`](src/toolHandler.ts:16).

-   **Изменить параметры вызова модели**: Настройки генерации (например, `temperature`) можно изменить в файле [`src/orchestrator.ts`](src/orchestrator.ts:14) в методе `processTaskWithRetries`.