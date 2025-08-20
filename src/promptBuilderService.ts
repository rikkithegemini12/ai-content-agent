// src/promptBuilderService.ts
import { ChatMessage } from './geminiService';
import { IPromptBuilder, PromptContext } from './interfaces';

export class PromptBuilderService implements IPromptBuilder {
    public build(context: PromptContext): ChatMessage[] {
        // ИЗМЕНЕНО: извлекаем currentDirectory из контекста
        const { userRequest, rolePromptTemplate, fileTreeString, fileContents, currentDirectory } = context;

        // 1. Собираем динамический контекст (файлы, дерево, CWD) в одну большую строку
        const fileTreeContext = `This is the file structure of the project:\n\`\`\`\n${fileTreeString}\`\`\``;
        
        // ДОБАВЛЕНО: Контекст текущей директории
        const currentDirectoryContext = `The current working directory for executing commands is: \`${currentDirectory}\` (relative to the project root). All file paths in tools should also be relative to the project root.`;

        let filesContentContext = '';
        if (fileContents && fileContents.length > 0) {
            filesContentContext = '\nHere is the content of the currently selected files:\n';
            for (const f of fileContents) {
                const normalizedPath = f.path.replace(/\\/g, '/');
                filesContentContext += `\n--- ${normalizedPath} ---\n${f.content}\n`;
            }
        } else {
            filesContentContext = '\nNo files are currently selected. You can request to read files using the `read_file` tool.';
        }

        // Составляющие полного контекста для модели
        const fullContext = `${fileTreeContext}\n\n${currentDirectoryContext}\n${filesContentContext}`;

        const messages: ChatMessage[] = [];

        // 2. Добавляем системную инструкцию (роль)
        messages.push({
            role: 'system',
            parts: [{ text: rolePromptTemplate }]
        });

        // 3. Добавляем сообщение пользователя, разделенное на части (parts)
        messages.push({
            role: 'user',
            parts: [
                // Part 1: Весь контекст
                { text: `Context:\n${fullContext}` },
                // Part 2: Прямой запрос пользователя
                { text: `\nUser Request: "${userRequest}"` }
            ]
        });

        return messages;
    }
}