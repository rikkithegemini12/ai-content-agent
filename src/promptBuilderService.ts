// src/promptBuilderService.ts
import { ChatMessage } from './geminiService';
import { IPromptBuilder, PromptContext } from './interfaces';

export class PromptBuilderService implements IPromptBuilder {
    public build(context: PromptContext): ChatMessage[] {
        const { userRequest, rolePromptTemplate, fileTreeString, fileContents, history } = context;

        // Пока что шаблоны захардкожены здесь. На следующем шаге мы вынесем их в config.
        const fileTreeContext = `This is the file structure of the project:\n\`\`\`\n${fileTreeString}\`\`\``;
        
        let filesContentContext = '';
        if (fileContents && fileContents.length > 0) {
            filesContentContext = '\nHere is the content of the currently selected files:\n';
            for (const f of fileContents) {
                const normalizedPath = f.path.replace(/\\/g, '/');
                filesContentContext += `\n--- ${normalizedPath} ---\n${f.content}\n`;
            }
        } else {
            filesContentContext = '\nNo files are currently selected. You can request to read files using the `read_file` action.';
        }

        const finalUserRequest = `\nMy request is: "${userRequest}"\n\nPlease provide your response as a single JSON object.`;

        // Заменяем плейсхолдеры
        let finalSystemPrompt = rolePromptTemplate
            .replace('{file_tree}', fileTreeContext)
            .replace('{file_contents}', filesContentContext)
            .replace('{user_request}', finalUserRequest);
            

        const messages: ChatMessage[] = [];

        // Добавляем системный промпт как первое сообщение от пользователя
        messages.push({ role: 'user', parts: [{ text: finalSystemPrompt }] });
        messages.push({ role: 'model', parts: [{ text: 'Understood. I will act as requested and provide my response in the specified JSON format.' }] });

        // Добавляем историю, если она есть
        if (history && history.length > 0) {
            messages.push(...history);
        }
        
        // Основной запрос пользователя добавляется в конце, так как системный промпт уже содержит все инструкции
        // Мы уже встроили его в `finalSystemPrompt`, поэтому отдельного сообщения не нужно.

        return messages;
    }
}