// src/webviewProvider.ts

import * as vscode from 'vscode';
import { FileTreeProvider } from './fileTreeProvider';
import { GeminiService, ChatMessage } from './geminiService';

export class WebviewProvider implements vscode.WebviewViewProvider {
    private webview?: vscode.Webview;
    private chatHistory: ChatMessage[] = [];

    constructor(
        private context: vscode.ExtensionContext,
        private fileTreeProvider: FileTreeProvider,
        private geminiService: GeminiService
    ) {}


    resolveWebviewView(webviewView: vscode.WebviewView): void {
        this.webview = webviewView.webview;
        
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this.context.extensionUri]
        };

        webviewView.webview.html = this.getWebviewContent();
        
        webviewView.webview.onDidReceiveMessage(async (message) => {
            switch (message.command) {
                case 'sendMessage':
                    // ИЗМЕНЕНО: Вызываем новую отладочную функцию
                    await this.handleSendMessageForDebug(message);
                    break;
                case 'getPrompts':
                    await this.sendPrompts();
                    break;
                case 'clearHistory':
                    this.chatHistory = [];
                    this.webview?.postMessage({ command: 'historyCleared' });
                    break;
            }
        });
    }
    
    // ... (show() остается тем же)
    show(): void {
        if (this.webview) {
            // Это более надежный способ показать панель
            vscode.commands.executeCommand('aiContextAgent.panel.focus');
        }
    }


    // НОВАЯ ФУНКЦИЯ ДЛЯ ОТЛАДКИ
    private async handleSendMessageForDebug(message: any): Promise<void> {
        try {
            const { text, selectedPrompt } = message;
            
            // 1. Получаем системный промпт
            const config = vscode.workspace.getConfiguration('aiContextAgent');
            const prompts = config.get<Record<string, string>>('prompts', {});
            const systemPrompt = selectedPrompt && prompts[selectedPrompt] ? prompts[selectedPrompt] : "No system prompt selected.";

            // 2. Генерируем дерево файлов
            const fileTreeString = this.fileTreeProvider.generateFileTreeString();

            // 3. Получаем контент выбранных файлов
            const fileContents = await this.fileTreeProvider.getSelectedFilesContent();

            // 4. Формируем полный контекст в виде одной большой строки
            let fullContext = `## System Prompt\n\n${systemPrompt}\n\n`;
            fullContext += `## Project Structure (Selected Files)\n\n\`\`\`\n${fileTreeString}\`\`\`\n\n`;
            fullContext += `## File Contents\n\n`;

            for (const file of fileContents) {
                // Заменяем обратные слеши на прямые для консистентности
                const normalizedPath = file.path.replace(/\\/g, '/');
                fullContext += `<file path="${normalizedPath}">\n${file.content}\n</file>\n\n`;
            }

            // 5. Отправляем этот контекст в webview для отображения
            this.webview?.postMessage({
                command: 'messageReceived',
                message: {
                    // Оборачиваем в <pre> для сохранения форматирования
                    text: `<pre>${this.escapeHtml(fullContext)}</pre>`,
                    isUser: false, // Отображаем как ответ от "модели"
                    timestamp: new Date().toISOString()
                }
            });

        } catch (error: any) {
            this.webview?.postMessage({
                command: 'messageError',
                error: error.message
            });
        }
    }

    // Вспомогательная функция для экранирования HTML
    private escapeHtml(text: string): string {
        return text
             .replace(/&/g, "&amp;")
             .replace(/</g, "&lt;")
             .replace(/>/g, "&gt;")
             .replace(/"/g, "&quot;")
             .replace(/'/g, "&#039;");
    }

    // ... (handleAgentActions не используется в режиме отладки, можно оставить)

    private async sendPrompts(): Promise<void> {
        const config = vscode.workspace.getConfiguration('aiContextAgent');
        const prompts = config.get<Record<string, string>>('prompts', {});
        
        this.webview?.postMessage({
            command: 'promptsReceived',
            prompts: prompts
        });
    }

    // УДАЛЕНО: sendSelectedFiles() больше не нужен

    // ИЗМЕНЕНО: HTML-контент без лишних блоков
    private getWebviewContent(): string {
        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>AI Context Agent</title>
    <style>
        body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background-color: var(--vscode-editor-background); margin: 0; padding: 10px; box-sizing: border-box; }
        .container { max-width: 100%; height: calc(100vh - 20px); display: flex; flex-direction: column; }
        .header { margin-bottom: 10px; }
        select { width: 100%; padding: 8px; background-color: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); border-radius: 3px; }
        .chat-container { flex: 1; display: flex; flex-direction: column; border: 1px solid var(--vscode-input-border); border-radius: 3px; overflow: hidden; }
        .messages { flex: 1; overflow-y: auto; padding: 15px; background-color: var(--vscode-editor-background); }
        .message { margin-bottom: 15px; padding: 10px; border-radius: 5px; word-wrap: break-word; white-space: pre-wrap; }
        .message.user { background-color: var(--vscode-button-background); color: var(--vscode-button-foreground); margin-left: 20px; }
        .message.assistant { background-color: var(--vscode-input-background); border: 1px solid var(--vscode-input-border); }
        .message pre { background-color: var(--vscode-textCodeBlock-background); padding: 10px; border-radius: 3px; overflow-x: auto; white-space: pre-wrap; font-family: var(--vscode-editor-font-family); }
        .input-container { padding: 10px; background-color: var(--vscode-input-background); border-top: 1px solid var(--vscode-input-border); display: flex; gap: 10px; }
        textarea { flex: 1; background-color: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border); border-radius: 3px; padding: 10px; resize: vertical; min-height: 60px; font-family: inherit; }
        button { background-color: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; border-radius: 3px; padding: 10px 20px; cursor: pointer; }
        button:hover { background-color: var(--vscode-button-hoverBackground); }
        .controls { margin-top: 10px; }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <select id="promptSelect">
                <option value="">Select prompt type...</option>
            </select>
            <div class="controls">
                <button onclick="clearHistory()">Clear Chat</button>
            </div>
        </div>
        
        <div class="chat-container">
            <div class="messages" id="messages"></div>
            <div class="input-container">
                <textarea id="messageInput" placeholder="Enter your message... (DEBUG MODE)"></textarea>
                <button id="sendButton" onclick="sendMessage()">Send (Show Context)</button>
            </div>
        </div>
    </div>

    <script>
        const vscode = acquireVsCodeApi();

        window.addEventListener('load', () => {
            vscode.postMessage({ command: 'getPrompts' });
        });

        window.addEventListener('message', event => {
            const message = event.data;
            switch (message.command) {
                case 'promptsReceived':
                    updatePromptSelector(message.prompts);
                    break;
                case 'messageReceived':
                    addMessage(message.message);
                    break;
                case 'messageError':
                    showError(message.error);
                    break;
                case 'historyCleared':
                    document.getElementById('messages').innerHTML = '';
                    break;
            }
        });

        function updatePromptSelector(prompts) {
            const select = document.getElementById('promptSelect');
            select.innerHTML = '<option value="">Select prompt type...</option>';
            for (const key of Object.keys(prompts)) {
                const option = document.createElement('option');
                option.value = key;
                option.textContent = key.charAt(0).toUpperCase() + key.slice(1);
                select.appendChild(option);
            }
        }

        function sendMessage() {
            const input = document.getElementById('messageInput');
            const promptSelect = document.getElementById('promptSelect');
            const text = input.value.trim();
            
            // Добавляем пользовательское сообщение в чат для наглядности
            addMessage({ text: text, isUser: true, timestamp: new Date().toISOString() });
            
            vscode.postMessage({
                command: 'sendMessage',
                text: text,
                selectedPrompt: promptSelect.value
            });
            input.value = '';
        }

        function addMessage(message) {
            const messages = document.getElementById('messages');
            const messageDiv = document.createElement('div');
            messageDiv.className = 'message ' + (message.isUser ? 'user' : 'assistant');
            messageDiv.innerHTML = message.text; // innerHTML, чтобы <pre> отрендерился
            messages.appendChild(messageDiv);
            messages.scrollTop = messages.scrollHeight;
        }
        
        function showError(error) { 
            const messages = document.getElementById('messages');
            const errorDiv = document.createElement('div');
            errorDiv.className = 'message assistant'; // Используем стиль ассистента для ошибок
            errorDiv.innerHTML = \`<pre style="color: var(--vscode-errorForeground);">Error: \${error}</pre>\`; // Используем обратные кавычки для интерполяции
            messages.appendChild(errorDiv);
            messages.scrollTop = messages.scrollHeight;
        }
        function clearHistory() { vscode.postMessage({ command: 'clearHistory' }); }

        document.getElementById('messageInput').addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendMessage();
            }
        });
    </script>
</body>
</html>`;
    }
}