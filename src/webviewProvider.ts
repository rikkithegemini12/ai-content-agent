// src/webviewProvider.ts
import * as vscode from 'vscode';
import { FileTreeProvider } from './fileTreeProvider';
import { GeminiService, ChatMessage } from './geminiService';
import * as path from 'path'; // Добавьте этот импорт, если его нет

type AgentStatus = 'idle' | 'awaiting_model_response' | 'awaiting_user_approval' | 'executing_actions';

type AgentAction = {
    type: 'read_file' | 'write_file' | 'create_file' | 'run_command' | 'message' | 'noop';
    payload?: any;
    explanation?: string;
};

type AgentRun = {
    id: string;
    status: AgentStatus;
    userRequest: string;
    roleKey: string;
    modelName: string;
    preparedContext?: {
        modelName: string;
        userMessage: string;
        rolePrompt?: string;
        temperature: number;
        fileTreeString: string; // Added
        fileContents?: { path: string; content: string }[];
        history?: ChatMessage[];
    };
    actionsQueue: AgentAction[];
    completedActions: AgentAction[];
    logs: string[];
    debugMode: boolean;
};

export class WebviewProvider implements vscode.WebviewViewProvider {
    public static readonly viewId = 'aiContextAgent.panel';

    private webview?: vscode.Webview;
    private agentRun?: AgentRun;

    constructor(
        private context: vscode.ExtensionContext,
        private fileTreeProvider: FileTreeProvider,
        private geminiService: GeminiService
    ) {}

    public resolveWebviewView(webviewView: vscode.WebviewView): void {
        this.webview = webviewView.webview;
        const extensionUri = this.context.extensionUri;

        this.webview.options = {
            enableScripts: true,
            localResourceRoots: [
                vscode.Uri.joinPath(extensionUri, 'node_modules'),
                vscode.Uri.joinPath(extensionUri, 'out'),
                vscode.Uri.joinPath(extensionUri, 'media')
            ]
        };

        this.webview.html = this.getWebviewContent(this.webview, extensionUri);

        this.webview.onDidReceiveMessage(async (message) => {
            try {
                switch (message.command) {
                    case 'getInitialState':
                        this.sendInitialState();
                        break;
                    case 'sendMessage':
                        this.startAgentRun(message.text, message.selectedRole, message.model, message.debugMode);
                        break;
                    case 'nextStep':
                        this.executeNextStep();
                        break;
                    case 'updateDebugMode':
                        await vscode.workspace.getConfiguration('aiContextAgent').update('debugMode', message.value, vscode.ConfigurationTarget.Global);
                        if (this.agentRun) this.agentRun.debugMode = message.value;
                        this.postSystemMessage(`Debug mode set to ${message.value}`);
                        break;
                    case 'clearChat':
                        this.agentRun = undefined;
                        this.webview?.postMessage({ command: 'clear' });
                        break;
                }
            } catch (err: any) {
                this.postErrorMessage(err.message || String(err));
            }
        });
    }

    private async sendInitialState(): Promise<void> {
        const config = vscode.workspace.getConfiguration('aiContextAgent');
        const roles = config.get<Record<string, { prompt: string; temperature: number }>>('roles', {});
        const debugMode = config.get<boolean>('debugMode', true);
        this.webview?.postMessage({ command: 'initialState', roles, debugMode });
    }

    private async startAgentRun(text: string, selectedRole: string, model: string, debugMode: boolean): Promise<void> {
        const config = vscode.workspace.getConfiguration('aiContextAgent');
        const roles = config.get<Record<string, { prompt: string; temperature: number }>>('roles', {});
        const roleConfig = roles[selectedRole] || { prompt: '', temperature: 0.7 };
        const fileTreeScope = config.get<string>('fileTreeScope', 'selected');

        const fileTreeString = fileTreeScope === 'full'
            ? this.fileTreeProvider.generateFullFileTreeString()
            : this.fileTreeProvider.generateSelectedFileTreeString();
            
        const fileContents = await this.fileTreeProvider.getSelectedFilesContent();

        const runId = `run_${Date.now()}`;
        this.agentRun = {
            id: runId,
            status: 'idle',
            userRequest: text,
            roleKey: selectedRole,
            modelName: model,
            actionsQueue: [],
            completedActions: [],
            logs: [`[${runId}] New run started. Role: ${selectedRole}, Model: ${model}, Debug: ${debugMode}`],
            debugMode: debugMode,
        };

        this.postUserMessage(text);

        const fullContext = {
            modelName: model,
            userMessage: text,
            rolePrompt: roleConfig.prompt,
            temperature: roleConfig.temperature,
            fileTreeString: fileTreeString,
            fileContents: fileContents,
            history: []
        };

        this.agentRun.preparedContext = fullContext;

        if (this.agentRun.debugMode) {
            this.agentRun.status = 'awaiting_user_approval';
            // --- НОВОЕ: Формируем детальный предпросмотр содержимого файлов ---
            let fileContentPreview = '';
            if (fileContents.length > 0) {
                fileContentPreview += '**Содержимое выбранных файлов для отправки:**\n\n';
                for (const file of fileContents) {
                    // Используем язык файла для подсветки синтаксиса в markdown
                    const lang = path.extname(file.path).substring(1) || 'text';
                    fileContentPreview += `\`\`\`${lang}\n--- ${file.path} ---\n${file.content}\n\`\`\`\n\n`;
                }
            } else {
                fileContentPreview = '**Содержимое 0 выбранных файлов будет отправлено.**';
            }
            // --- КОНЕЦ НОВОГО БЛОКА ---
            const previewText = `
## Контекст для модели (DEBUG)

**Роль:** ${selectedRole}
**Модель:** ${model}
**Температура:** ${roleConfig.temperature}
**Режим структуры файлов:** ${fileTreeScope}
**Системный промпт:**
\`\`\`
${roleConfig.prompt}
\`\`\`
**Структура файлов:**
\`\`\`
${fileTreeString}
\`\`\`
**Содержимое ${fileContents.length} выбранных файлов будет отправлено.**

Нажмите "Next Step", чтобы отправить этот контекст модели.
            `;
            this.postSystemMessage(previewText, true);
            this.updateUIState();
        } else {
            this.agentRun.status = 'awaiting_model_response';
            this.updateUIState();
            this.postSystemMessage(`Отправка запроса модели ${model}...`);
            await this.executeNextStep();
        }
    }

    private async executeNextStep(): Promise<void> {
        if (!this.agentRun) {
            this.postErrorMessage('No active agent run.');
            return;
        }

        const currentStatus = this.agentRun.status;
        this.agentRun.logs.push(`Executing step from status: ${currentStatus}`);

        try {
            if (currentStatus === 'awaiting_user_approval') {
                this.agentRun.status = 'awaiting_model_response';
                this.updateUIState();
                this.postSystemMessage(`Отправка запроса модели ${this.agentRun.modelName}...`);

                const ctx = this.agentRun.preparedContext!;
                const response = await this.geminiService.generateResponse(
                    ctx.modelName,
                    ctx.userMessage,
                    ctx.rolePrompt,
                    ctx.temperature,
                    ctx.fileTreeString,
                    ctx.fileContents,
                    ctx.history
                );

                this.postModelMessage(`\`\`\`json\n${response.text}\n\`\`\``);

                const actions = this.parseActionsFromModel(response.text);
                if (actions.length > 0) {
                    this.agentRun.actionsQueue.push(...actions);
                    this.agentRun.status = 'executing_actions';
                    this.postSystemMessage(`Модель предложила ${actions.length} действий. Нажмите "Next Step" для выполнения.`);
                } else {
                    this.agentRun.status = 'idle';
                    this.postSystemMessage('Модель не предложила действий. Задание завершено.');
                }

                if (!this.agentRun.debugMode && this.agentRun.actionsQueue.length > 0) {
                    await this.executeAllActions();
                }

            } else if (currentStatus === 'executing_actions') {
                const action = this.agentRun.actionsQueue.shift();
                if (!action) {
                    this.agentRun.status = 'idle';
                    this.postSystemMessage('Все действия выполнены.');
                    this.updateUIState();
                    return;
                }

                this.postSystemMessage(`Выполнение: \`${action.type}\`\n\`\`\`json\n${JSON.stringify(action.payload || {}, null, 2)}\n\`\`\``, true);

                const result = await this.performAction(action);
                this.agentRun.completedActions.push(action);
                this.agentRun.logs.push(`Action ${action.type} result: ${result}`);

                this.postSystemMessage(`Результат:\n\`\`\`\n${result}\n\`\`\``, true);

                if (this.agentRun.actionsQueue.length === 0) {
                    this.agentRun.status = 'idle';
                    this.postSystemMessage('Все действия выполнены.');
                }

                if (!this.agentRun.debugMode && this.agentRun.actionsQueue.length > 0) {
                    await this.executeAllActions();
                }
            }
        } catch (err: any) {
            this.postErrorMessage(err.message || String(err));
            if (this.agentRun) {
                this.agentRun.status = 'idle';
            }
        } finally {
            this.updateUIState();
        }
    }

    private async executeAllActions(): Promise<void> {
        if (!this.agentRun) return;
        while (this.agentRun.actionsQueue.length > 0) {
            await this.executeNextStep();
        }
    }

    private async performAction(action: AgentAction): Promise<string> {
        switch (action.type) {
            case 'read_file':
                return this.geminiService.executeFileOperation('read', action.payload?.path);
            case 'write_file':
            case 'create_file':
                vscode.commands.executeCommand('aiContextAgent.refreshFiles');
                return this.geminiService.executeFileOperation(action.type === 'create_file' ? 'create' : 'write', action.payload?.path, action.payload?.content);
            case 'run_command':
                return this.geminiService.executeCommand(action.payload?.command, action.payload?.cwd);
            case 'message':
                this.postModelMessage(action.payload?.text ?? action.explanation ?? '');
                return `MESSAGE_SENT: User has been notified.`;
            case 'noop':
                return 'NOOP: No operation performed. Task is considered complete.';
            default:
                const unknownType = (action as any).type;
                this.postErrorMessage(`Unknown action type received from model: '${unknownType}'`);
                return `ERROR: Unknown action type '${unknownType}'`;
        }
    }

    private parseActionsFromModel(text: string): AgentAction[] {
        try {
            // Since we requested "application/json", the text should be a valid JSON string.
            const parsed = JSON.parse(text);
            if (Array.isArray(parsed.actions)) {
                // Filter out any malformed actions just in case
                return parsed.actions.filter((a: any) => a && typeof a.type === 'string');
            }
            this.postErrorMessage(`Parsed JSON does not contain an 'actions' array. Response: ${text}`);
            return [];
        } catch (err) {
            this.postErrorMessage(`Failed to parse model's JSON response: ${(err as Error).message}\nRaw response:\n${text}`);
            // Fallback to regex for cases where the model still wraps the JSON in text or markdown
            const fencedRegex = /```(?:json)?\n([\s\S]*?)\n```/g;
            const match = fencedRegex.exec(text);
            if (match && match[1]) {
                return this.parseActionsFromModel(match[1]); // Recurse with the extracted content
            }
            return [];
        }
    }

    // --- Методы для отправки сообщений в Webview ---

    private postUserMessage(text: string) {
        this.webview?.postMessage({ command: 'addMessage', message: { from: 'user', text } });
    }
    private postModelMessage(text: string) {
        this.webview?.postMessage({ command: 'addMessage', message: { from: 'model', text, isMarkdown: true } });
    }
    private postSystemMessage(text: string, isMarkdown: boolean = false) {
        this.webview?.postMessage({ command: 'addMessage', message: { from: 'system', text, isMarkdown } });
    }
    private postErrorMessage(text: string) {
        this.webview?.postMessage({ command: 'addMessage', message: { from: 'error', text } });
    }

    private updateUIState() {
        if (!this.webview || !this.agentRun) return;

        let nextStepLabel = '';
        if (this.agentRun.debugMode) {
            switch (this.agentRun.status) {
                case 'awaiting_user_approval':
                    nextStepLabel = 'Send to Model';
                    break;
                case 'executing_actions':
                    nextStepLabel = `Execute: ${this.agentRun.actionsQueue[0]?.type || 'action'}`;
                    break;
            }
        }

        const isBusy = this.agentRun.status === 'awaiting_model_response';
        const showNextStep = this.agentRun.debugMode && (this.agentRun.status === 'awaiting_user_approval' || this.agentRun.status === 'executing_actions');

        this.webview.postMessage({
            command: 'updateState',
            state: {
                isBusy,
                showNextStep,
                nextStepLabel
            }
        });
    }

    private getWebviewContent(webview: vscode.Webview, extensionUri: vscode.Uri): string {
        const nonce = getNonce();
        const toolkitUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'node_modules', '@vscode', 'webview-ui-toolkit', 'dist', 'toolkit.js'));
        const markdownItUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'markdown-it.min.js'));

        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};">

    <script type="module" nonce="${nonce}" src="${toolkitUri}"></script>
    <script nonce="${nonce}" src="${markdownItUri}"></script>

    <title>AI Context Agent</title>
    <style>
        body, html {
            margin: 0;
            padding: 0;
            width: 100%;
            height: 100%;
            overflow: hidden;
            color: var(--vscode-editor-foreground);
            background-color: var(--vscode-editor-background);
            font-family: var(--vscode-font-family);
        }
        .container {
            display: flex;
            flex-direction: column;
            height: 100vh;
        }
        .header {
            display: flex;
            gap: 8px;
            padding: 8px;
            align-items: center;
            border-bottom: 1px solid var(--vscode-sideBar-border, var(--vscode-editorGroup-border));
        }
        .header vscode-dropdown {
            min-width: 120px;
        }
        .header .controls {
            margin-left: auto;
            display: flex;
            gap: 8px;
            align-items: center;
        }
        .chat-container {
            flex-grow: 1;
            overflow-y: auto;
            padding: 8px;
        }
        .message {
            margin-bottom: 12px;
            white-space: pre-wrap;
            word-wrap: break-word;
        }
        .message strong {
            display: block;
            margin-bottom: 4px;
            font-size: 0.8em;
            opacity: 0.8;
        }
        .message.user {
            background-color: var(--vscode-list-activeSelectionBackground);
            padding: 8px;
            border-radius: 4px;
        }
        .message.model {
            background-color: var(--vscode-input-background);
            padding: 8px;
            border-radius: 4px;
        }
        .message.system, .message.error {
            padding: 4px 8px;
            font-size: 0.9em;
            opacity: 0.8;
            border-left: 3px solid var(--vscode-editorWarning-foreground);
        }
        .message.error {
             border-left-color: var(--vscode-editorError-foreground);
             color: var(--vscode-editorError-foreground);
        }
        .input-area {
            display: flex;
            padding: 8px;
            gap: 8px;
            border-top: 1px solid var(--vscode-sideBar-border, var(--vscode-editorGroup-border));
            align-items: flex-start;
        }
        vscode-text-area {
            flex-grow: 1;
            width: 100%;
        }
        .action-buttons {
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .hidden {
            display: none;
        }
        /* Стили для кода внутри markdown */
        .message pre {
            background-color: var(--vscode-textBlockQuote-background);
            border: 1px solid var(--vscode-textBlockQuote-border);
            padding: 10px;
            border-radius: 4px;
            overflow-x: auto;
        }
        .message code {
            font-family: var(--vscode-editor-font-family);
            font-size: var(--vscode-editor-font-size);
        }
        .message p > code {
            background-color: var(--vscode-textCodeBlock-background);
            padding: 2px 4px;
            border-radius: 3px;
        }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <vscode-dropdown id="roleSelect"></vscode-dropdown>
            <vscode-dropdown id="modelSelect">
                <vscode-option value="gemini-2.5-flash">Gemini 2.5 Flash</vscode-option>
                <vscode-option value="gemini-2.5-pro">Gemini 2.5 Pro</vscode-option>
            </vscode-dropdown>
            <div class="controls">
                <vscode-checkbox id="debugToggle">DEBUG</vscode-checkbox>
                <vscode-button id="clearBtn" appearance="secondary">Clear</vscode-button>
            </div>
        </div>
        <div class="chat-container" id="chat"></div>
        <div class="input-area">
            <vscode-text-area id="userInput" placeholder="Your request..." rows="3"></vscode-text-area>
            <div class="action-buttons">
                <vscode-button id="sendBtn" appearance="primary">Send</vscode-button>
                <vscode-button id="nextStepBtn" appearance="primary" class="hidden">Next Step</vscode-button>
            </div>
        </div>
    </div>

    <script nonce="${nonce}">
        // Инициализируем markdown-it
        const md = window.markdownit({
            html: false, // Безопасность: не рендерить HTML теги внутри markdown
            linkify: true, // Автоматически превращать URL в ссылки
            typographer: true // Включать красивые кавычки и другие типографские замены
        });

        const vscode = acquireVsCodeApi();

        const chat = document.getElementById('chat');
        const roleSelect = document.getElementById('roleSelect');
        const modelSelect = document.getElementById('modelSelect');
        const debugToggle = document.getElementById('debugToggle');
        const userInput = document.getElementById('userInput');
        const sendBtn = document.getElementById('sendBtn');
        const nextStepBtn = document.getElementById('nextStepBtn');
        const clearBtn = document.getElementById('clearBtn');

        window.addEventListener('message', event => {
            const msg = event.data;
            switch(msg.command) {
                case 'initialState':
                    populateRoles(msg.roles);
                    debugToggle.checked = msg.debugMode;
                    break;
                case 'addMessage':
                    addMessage(msg.message);
                    break;
                case 'updateState':
                    updateUI(msg.state);
                    break;
                case 'clear':
                    chat.innerHTML = '';
                    break;
            }
        });

        function populateRoles(roles) {
            roleSelect.innerHTML = '';
            if (!roles || Object.keys(roles).length === 0) {
                roleSelect.innerHTML = '<vscode-option value="">(no roles)</vscode-option>';
                return;
            }
            for (const key in roles) {
                const option = document.createElement('vscode-option');
                option.value = key;
                option.textContent = key;
                roleSelect.appendChild(option);
            }
        }

        function addMessage(message) {
            const div = document.createElement('div');
            div.className = 'message ' + message.from;

            const strong = document.createElement('strong');
            strong.textContent = message.from.toUpperCase();
            div.appendChild(strong);

            const contentDiv = document.createElement('div');
            // Используем markdown-it для рендеринга, если сообщение от модели или системное с флагом isMarkdown
            if (message.from === 'model' || (message.from === 'system' && message.isMarkdown)) {
                 contentDiv.innerHTML = md.render(message.text);
            } else {
                 contentDiv.textContent = message.text;
            }
            div.appendChild(contentDiv);

            chat.appendChild(div);
            chat.scrollTop = chat.scrollHeight;
        }

        function updateUI(state) {
            sendBtn.disabled = state.isBusy;
            userInput.disabled = state.isBusy;

            if (state.showNextStep) {
                nextStepBtn.classList.remove('hidden');
                nextStepBtn.textContent = state.nextStepLabel || 'Next Step';
            } else {
                nextStepBtn.classList.add('hidden');
            }
        }

        sendBtn.addEventListener('click', () => {
            const text = userInput.value.trim();
            if (!text) return;
            vscode.postMessage({
                command: 'sendMessage',
                text: text,
                selectedRole: roleSelect.value,
                model: modelSelect.value,
                debugMode: debugToggle.checked
            });
            userInput.value = '';
        });

        nextStepBtn.addEventListener('click', () => {
            vscode.postMessage({ command: 'nextStep' });
        });

        clearBtn.addEventListener('click', () => {
            vscode.postMessage({ command: 'clearChat' });
        });

        debugToggle.addEventListener('change', () => {
            vscode.postMessage({ command: 'updateDebugMode', value: debugToggle.checked });
        });

        userInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendBtn.click();
            }
        });

        // Запрашиваем начальное состояние при загрузке
        vscode.postMessage({ command: 'getInitialState' });
    </script>
</body>
</html>`;
    }
}

function getNonce() {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}