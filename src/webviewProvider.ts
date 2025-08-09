// src/webviewProvider.ts
import * as vscode from 'vscode';
import { FileTreeProvider } from './fileTreeProvider';
import { GeminiService } from './geminiService';

type AgentAction = {
    type: 'read_file' | 'write_file' | 'create_file' | 'run_command' | 'message' | 'noop';
    payload?: any;
    explanation?: string;
};

type AgentRun = {
    id: string;
    userRequest: string;
    roleKey: string;
    modelName: string;
    actionsQueue: AgentAction[];
    completedActions: AgentAction[];
    logs: string[]; // human readable logs
    debugSteps: any[]; // raw debug trace entries
    mode: 'auto' | 'step';
    running: boolean;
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
        this.webview.options = {
            enableScripts: true,
            localResourceRoots: [this.context.extensionUri]
        };

        this.webview.html = this.getWebviewContent();

        this.webview.onDidReceiveMessage(async (message) => {
            try {
                switch (message.command) {
                    case 'getPrompts':
                        return this.sendRoles();
                    case 'sendMessage':
                        return this.startAgentRun(message);
                    case 'nextStep':
                        return this.executeNextStep();
                    case 'toggleDebug':
                        return this.toggleDebug(message.value);
                    case 'setMode':
                        return this.setMode(message.mode);
                    case 'clearHistory':
                        return this.clearHistory();
                    case 'requestFileContent':
                        return this.handleFileRequest(message.path);
                    default:
                        console.warn('Unknown message from webview', message);
                }
            } catch (err: any) {
                this.postDebug({ type: 'error', error: err.message || String(err) });
            }
        });
    }

    // Отправить роли из настроек в webview
    private async sendRoles(): Promise<void> {
        const config = vscode.workspace.getConfiguration('aiContextAgent');
        const roles = config.get<Record<string, { prompt: string; temperature: number }>>('roles', {});
        const debugMode = config.get<boolean>('debugMode', true);
        this.webview?.postMessage({ command: 'promptsReceived', roles, debugMode });
    }

    // Начать новый агентский run
    private async startAgentRun(message: any): Promise<void> {
        const { text, selectedRole, model } = message;
        const config = vscode.workspace.getConfiguration('aiContextAgent');
        const roles = config.get<Record<string, { prompt: string; temperature: number }>>('roles', {});
        const roleConfig = roles[selectedRole] || { prompt: '', temperature: 0.7 };

        // Сформировать контекст: дерево выбранных файлов + содержимое выбранных файлов
        const fileTreeString = this.fileTreeProvider.generateFileTreeString();
        const fileContents = await this.fileTreeProvider.getSelectedFilesContent();

        // Создаём новый run
        const runId = `run_${Date.now()}`;
        this.agentRun = {
            id: runId,
            userRequest: text,
            roleKey: selectedRole,
            modelName: model || 'gemini-2.0',
            actionsQueue: [],
            completedActions: [],
            logs: [],
            debugSteps: [],
            mode: 'step',
            running: false
        };

        // Логируем входные данные (и в DEBUG показываем полный контекст)
        this.log(`=== Agent Run ${runId} started ===`);
        this.log(`Role: ${selectedRole} (temp=${roleConfig.temperature})`);
        this.log(`Model: ${this.agentRun.modelName}`);
        this.log(`User request: ${text}`);
        this.log('Project structure (selected):\n' + fileTreeString);

        // Отправим предварительный контекст в чат (в виде одного сообщения)
        const showDebug = config.get<boolean>('debugMode', true);
        if (showDebug) {
            const fullContext = {
                systemPrompt: roleConfig.prompt,
                projectTree: fileTreeString,
                selectedFiles: fileContents.map(f => ({ path: f.path })),
                userRequest: text
            };
            this.postDebug({ type: 'initial_context', data: fullContext });
        }

        // Теперь делаем первый вызов модели
        this.agentRun.running = true;
        this.postChat({ from: 'system', text: `Запрос отправлен роли "${selectedRole}" (mode=${this.agentRun.mode}).` });

        try {
            const response = await this.geminiService.generateResponse(
                this.agentRun.modelName,
                text,
                roleConfig.prompt,
                roleConfig.temperature,
                fileContents,
                [] // history empty for now
            );

            // Записываем debug payload если есть
            if (response.debug) {
                this.agentRun.debugSteps.push({ step: 'model_response', debug: response.debug });
                this.postDebug({ type: 'model_payload', data: response.debug });
            }

            // Добавим ответ модели в лог/чат
            this.log(`Model response:\n${response.text}`);
            this.postChat({ from: 'model', text: response.text });

            // Попробуем распарсить действия, которые модель может предложить
            const actions = this.parseActionsFromModel(response.text);
            if (actions.length > 0) {
                this.log(`Model proposed ${actions.length} action(s).`);
                this.agentRun.actionsQueue.push(...actions);
            } else {
                this.log('No explicit actions found in model response.');
            }

            // Если режим авто — выполняем по очереди
            const executionMode = this.agentRun.mode;
            if (executionMode === 'auto') {
                await this.executeAllActions();
            } else {
                // в step-by-step — просто информируем об очереди
                this.postChat({ from: 'system', text: `Actions in queue: ${this.agentRun.actionsQueue.length}. Нажмите Next Step для выполнения следующего шага.` });
            }
        } catch (err: any) {
            this.log(`Error during model call: ${err.message || String(err)}`);
            this.postDebug({ type: 'error', error: err.message || String(err) });
        } finally {
            // run не завершён — ждём действий (если в step mode)
            this.agentRun.running = true;
        }
    }

    // Выполнить все действия подряд (авто-режим)
    private async executeAllActions(): Promise<void> {
        if (!this.agentRun) return;
        while (this.agentRun.actionsQueue.length > 0) {
            await this.executeNextStep();
        }
        this.postChat({ from: 'system', text: 'All actions executed.' });
        this.agentRun.running = false;
    }

    // Выполнить следующий шаг из очереди
    private async executeNextStep(): Promise<void> {
        if (!this.agentRun) {
            this.postChat({ from: 'system', text: 'No active agent run.' });
            return;
        }
        const action = this.agentRun.actionsQueue.shift();
        if (!action) {
            this.postChat({ from: 'system', text: 'No actions in queue.' });
            return;
        }

        this.log(`Executing action: ${JSON.stringify(action)}`);
        this.postDebug({ type: 'action_execution', action });

        // Обработаем экшн
        let resultOutput = '';
        try {
            switch (action.type) {
                case 'read_file': {
                    const path = action.payload?.path;
                    if (!path) {
                        resultOutput = 'read_file action missing "path"';
                    } else {
                        // используем geminiService.executeFileOperation
                        const res = await this.geminiService.executeFileOperation('read', path);
                        resultOutput = res;
                        // если успешен — отправим содержимое в чат (как ответ модели/операции)
                        if (res.startsWith('READ_SUCCESS:')) {
                            const content = res.replace(/^READ_SUCCESS:[^\n]*\n?/, '');
                            this.postChat({ from: 'system', text: `Read file ${path}:\n${content}` });
                        } else {
                            this.postChat({ from: 'system', text: `${res}` });
                        }
                    }
                    break;
                }
                case 'write_file':
                case 'create_file': {
                    const path = action.payload?.path;
                    const content = action.payload?.content ?? '';
                    if (!path) {
                        resultOutput = `${action.type} missing "path"`;
                    } else {
                        const op = action.type === 'create_file' ? 'create' : 'write';
                        const res = await this.geminiService.executeFileOperation(op as any, path, content);
                        resultOutput = res;
                        this.postChat({ from: 'system', text: res });
                        // обновим дерево файлов
                        vscode.commands.executeCommand('aiContextAgent.refreshFiles');
                    }
                    break;
                }
                case 'run_command': {
                    const cmd = action.payload?.command;
                    const cwd = action.payload?.cwd;
                    if (!cmd) {
                        resultOutput = 'run_command missing "command"';
                    } else {
                        const res = await this.geminiService.executeCommand(cmd, cwd);
                        resultOutput = res;
                        this.postChat({ from: 'system', text: res });
                    }
                    break;
                }
                case 'message': {
                    // просто добавим сообщение в лог/чат
                    const content = action.payload?.text ?? action.explanation ?? '';
                    resultOutput = `MESSAGE:${content}`;
                    this.postChat({ from: 'system', text: content });
                    break;
                }
                case 'noop': {
                    resultOutput = 'NOOP';
                    this.postChat({ from: 'system', text: 'No operation.' });
                    break;
                }
                default:
                    resultOutput = `UNKNOWN_ACTION:${JSON.stringify(action)}`;
                    this.postChat({ from: 'system', text: resultOutput });
            }
        } catch (err: any) {
            resultOutput = `ERROR executing action: ${err.message || String(err)}`;
            this.postChat({ from: 'system', text: resultOutput });
        }

        this.agentRun.completedActions.push(action);
        this.agentRun.logs.push(`Action executed: ${JSON.stringify(action)} => ${resultOutput}`);
        this.postDebug({ type: 'action_result', action, result: resultOutput });

        // После выполнения шага — если очередь пуста, можно вызвать модель снова с обновлённым контекстом
        if (this.agentRun.actionsQueue.length === 0) {
            // Опционально: спросим модель, что дальше — и добавим новые действия.
            // Для простоты в этом релизе мы не делаем автоматический follow-up.
            this.postChat({ from: 'system', text: 'Queue empty. Если нужно, отправьте новый запрос или нажмите Run для автоматического выполнения.' });
            this.agentRun.running = false;
        } else {
            this.postChat({ from: 'system', text: `Actions remaining: ${this.agentRun.actionsQueue.length}.` });
        }
    }

    // Попытка распарсить JSON-инструкции от модели.
    // Ожидаем, что модель может возвращать что-то вроде:
    // ```json
    // { "actions": [ { "type":"read_file", "payload": { "path":"src/foo.ts" } }, ... ] }
    // ```
    private parseActionsFromModel(text: string): AgentAction[] {
        const actions: AgentAction[] = [];

        // Поиск JSON-блоков внутри ответа
        const jsonBlocks: string[] = [];
        const fencedRegex = /```(?:json)?\n([\s\S]*?)\n```/g;
        let m;
        while ((m = fencedRegex.exec(text)) !== null) {
            jsonBlocks.push(m[1]);
        }

        // Если нет fenced blocks — попробуем найти просто {...}
        if (jsonBlocks.length === 0) {
            const braceRegex = /(\{[\s\S]*\})/;
            const mm = braceRegex.exec(text);
            if (mm) jsonBlocks.push(mm[1]);
        }

        for (const jb of jsonBlocks) {
            try {
                const parsed = JSON.parse(jb);
                if (Array.isArray(parsed.actions)) {
                    for (const a of parsed.actions) {
                        actions.push(a as AgentAction);
                    }
                } else if (Array.isArray(parsed)) {
                    // если модель вернула массив действий
                    for (const a of parsed) actions.push(a as AgentAction);
                } else if (parsed.action) {
                    actions.push(parsed.action as AgentAction);
                }
            } catch (err) {
                // игнорируем ошибки парсинга — но логируем
                this.postDebug({ type: 'parse_error', raw: jb, error: (err as Error).message });
            }
        }

        // Также поддержка простых инструкций: если модель пишет "READ: path", "WRITE: path ::: content"
        const простые = text.split('\n').map(l => l.trim()).filter(Boolean);
        for (const line of простые) {
            const readMatch = /^READ:\s*(.+)$/i.exec(line);
            const writeMatch = /^WRITE:\s*(.+?)\s*:::\s*([\s\S]+)$/i.exec(line);
            const cmdMatch = /^CMD:\s*(.+)$/i.exec(line);
            if (readMatch) {
                actions.push({ type: 'read_file', payload: { path: readMatch[1].trim() } });
            } else if (writeMatch) {
                actions.push({ type: 'write_file', payload: { path: writeMatch[1].trim(), content: writeMatch[2] } });
            } else if (cmdMatch) {
                actions.push({ type: 'run_command', payload: { command: cmdMatch[1].trim() } });
            }
        }

        return actions;
    }

    // Запрос содержимого файла (webview может просить конкретный файл)
    private async handleFileRequest(path: string) {
        const files = await this.fileTreeProvider.getSelectedFilesContent();
        const found = files.find(f => f.path === path || f.path.replace(/\\/g, '/') === path);
        if (found) {
            this.webview?.postMessage({ command: 'fileContent', path, content: found.content });
        } else {
            // Пытаемся прочитать напрямую
            try {
                const full = vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, path);
                const doc = await vscode.workspace.openTextDocument(full);
                this.webview?.postMessage({ command: 'fileContent', path, content: doc.getText() });
            } catch (err: any) {
                this.webview?.postMessage({ command: 'fileContent', path, content: `[Error reading file: ${err.message || String(err)}]` });
            }
        }
    }

    private setMode(mode: 'auto' | 'step') {
        if (!this.agentRun) return;
        this.agentRun.mode = mode;
        this.postChat({ from: 'system', text: `Mode set to ${mode}` });
    }

    private async toggleDebug(value: boolean) {
        await vscode.workspace.getConfiguration('aiContextAgent').update('debugMode', value, true);
        this.postChat({ from: 'system', text: `Debug mode set to ${value}` });
    }

    private clearHistory() {
        this.postChat({ from: 'system', text: 'Chat cleared (client-side).' });
        // send message to UI to clear messages
        this.webview?.postMessage({ command: 'historyCleared' });
    }

    // Логирование для UI
    private log(text: string) {
        if (!this.agentRun) {
            // transient logging to webview
            this.webview?.postMessage({ command: 'log', text });
        } else {
            this.agentRun.logs.push(text);
            this.webview?.postMessage({ command: 'log', text });
        }
    }

    private postChat(payload: { from: 'user' | 'model' | 'system'; text: string }) {
        this.webview?.postMessage({ command: 'chat', message: payload });
    }

    private postDebug(payload: any) {
        // отправляем только если debugMode включён в настройках
        const debugMode = vscode.workspace.getConfiguration('aiContextAgent').get<boolean>('debugMode', true);
        if (debugMode) {
            this.webview?.postMessage({ command: 'debug', data: payload });
        }
    }

    // HTML для вебвью
    private getWebviewContent(): string {
        const nonce = getNonce();
        // простой стиль, уменьшенный селектор и кнопки справа
        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' vscode-resource:; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>AI Context Agent</title>
<style>
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); margin: 0; padding: 10px; box-sizing: border-box; }
    .top { display:flex; gap:8px; align-items:center; margin-bottom:8px; }
    select#role { width: 160px; padding:6px; border-radius:4px; background:var(--vscode-input-background); color:var(--vscode-input-foreground); border:1px solid var(--vscode-input-border); }
    .controls { display:flex; gap:8px; align-items:center; margin-left: auto; }
    .controls button, button { padding:6px 10px; border-radius:4px; border: none; cursor: pointer; background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
    .chat { border:1px solid var(--vscode-input-border); border-radius:6px; overflow:auto; height: 56vh; padding:10px; background: var(--vscode-editor-background); }
    .msg { margin-bottom:10px; white-space:pre-wrap; word-break:break-word; padding:6px; border-radius:4px; }
    .msg.user { background: var(--vscode-button-background); color: var(--vscode-button-foreground); margin-left: 20px; }
    .msg.model { background: var(--vscode-input-background); border:1px solid var(--vscode-input-border); }
    .msg.system { background: transparent; color: var(--vscode-descriptionForeground); font-size: 12px; }
    .debug { background:#1e1e1e; color:#9cff9c; padding:8px; border-radius:4px; overflow:auto; max-height: 200px; }
    .input { display:flex; gap:8px; margin-top:8px; align-items:flex-end; }
    textarea { flex:1; min-height:70px; padding:8px; border-radius:6px; border:1px solid var(--vscode-input-border); background:var(--vscode-input-background); color:var(--vscode-input-foreground); resize: vertical; font-family: var(--vscode-editor-font-family); }
    .small { font-size: 12px; color: var(--vscode-descriptionForeground); }
</style>
</head>
<body>
    <div class="top">
        <select id="roleSelect"><option>Loading roles...</option></select>
        <select id="modelSelect">
            <option value="gemini-2.0">gemini-2.0</option>
            <option value="gemini-2.5-pro">gemini-2.5-pro</option>
        </select>
        <div style="display:flex; gap:6px;">
            <button id="runAutoBtn">Run (Auto)</button>
            <button id="runStepBtn">Run (Step)</button>
            <button id="nextStepBtn">Next Step</button>
        </div>
        <div class="controls">
            <label class="small">DEBUG <input type="checkbox" id="debugToggle" /></label>
            <button id="clearBtn">Clear</button>
        </div>
    </div>

    <div class="chat" id="chat"></div>

    <div class="input">
        <textarea id="userInput" placeholder="Enter your message..."></textarea>
        <div style="display:flex; flex-direction:column; gap:8px;">
            <button id="sendBtn">Send</button>
            <button id="attachTreeBtn">Show Project Tree</button>
        </div>
    </div>

<script nonce="${nonce}">
    const vscode = acquireVsCodeApi();

    // Initialize
    const roleSelect = document.getElementById('roleSelect');
    const modelSelect = document.getElementById('modelSelect');
    const chat = document.getElementById('chat');
    const debugToggle = document.getElementById('debugToggle');
    const userInput = document.getElementById('userInput');

    window.addEventListener('message', event => {
        const msg = event.data;
        switch(msg.command) {
            case 'promptsReceived':
                populateRoles(msg.roles || {});
                if (typeof msg.debugMode === 'boolean') debugToggle.checked = msg.debugMode;
                break;
            case 'chat':
                appendChat(msg.message);
                break;
            case 'log':
                appendSystem(msg.text);
                break;
            case 'debug':
                appendDebug(msg.data);
                break;
            case 'historyCleared':
                chat.innerHTML = '';
                break;
            case 'fileContent':
                appendChat({ from: 'system', text: 'File content for '+msg.path + '\\n' + msg.content });
                break;
        }
    });

    // Request roles on load
    vscode.postMessage({ command: 'getPrompts' });

    function populateRoles(roles) {
        roleSelect.innerHTML = '';
        const keys = Object.keys(roles || {});
        if (keys.length === 0) {
            const opt = document.createElement('option'); opt.value=''; opt.textContent='(no roles)'; roleSelect.appendChild(opt);
            return;
        }
        keys.forEach(k => {
            const opt = document.createElement('option'); opt.value=k; opt.textContent = k;
            roleSelect.appendChild(opt);
        });
    }

    function appendChat(message) {
        const div = document.createElement('div');
        div.className = 'msg ' + (message.from === 'user' ? 'user' : (message.from === 'model' ? 'model' : 'system'));
        const time = new Date().toLocaleTimeString();
        div.innerHTML = '<strong>['+time+'] ' + message.from.toUpperCase() + '</strong>\\n' + escapeHtml(message.text);
        chat.appendChild(div);
        chat.scrollTop = chat.scrollHeight;
    }

    function appendSystem(text) {
        const div = document.createElement('div');
        div.className = 'msg system';
        div.innerText = text;
        chat.appendChild(div);
        chat.scrollTop = chat.scrollHeight;
    }

    function appendDebug(obj) {
        const pre = document.createElement('pre');
        pre.className = 'debug';
        pre.textContent = JSON.stringify(obj, null, 2);
        chat.appendChild(pre);
        chat.scrollTop = chat.scrollHeight;
    }

    function escapeHtml(s) {
        if (!s) return '';
        return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
    }

    // UI handlers
    document.getElementById('sendBtn').addEventListener('click', () => {
        const text = userInput.value.trim();
        if (!text) return;
        appendChat({ from: 'user', text });
        vscode.postMessage({ command: 'sendMessage', text, selectedRole: roleSelect.value, model: modelSelect.value });
        userInput.value = '';
    });

    document.getElementById('nextStepBtn').addEventListener('click', () => {
        vscode.postMessage({ command: 'nextStep' });
    });

    document.getElementById('runAutoBtn').addEventListener('click', () => {
        vscode.postMessage({ command: 'setMode', mode: 'auto' });
        // Optionally start: re-send last input? Here we simply set the mode; user can press Send to start
    });

    document.getElementById('runStepBtn').addEventListener('click', () => {
        vscode.postMessage({ command: 'setMode', mode: 'step' });
    });

    document.getElementById('clearBtn').addEventListener('click', () => {
        vscode.postMessage({ command: 'clearHistory' });
    });

    document.getElementById('attachTreeBtn').addEventListener('click', () => {
        // Запросим у расширения дерево выбранных файлов, которое вернётся как log
        // Для этого мы отправляем "sendMessage" с пустым текстом и роль debug, либо можем добавить отдельную команду.
        vscode.postMessage({ command: 'sendMessage', text: '[SHOW_TREE]', selectedRole: roleSelect.value, model: modelSelect.value });
    });

    debugToggle.addEventListener('change', () => {
        vscode.postMessage({ command: 'toggleDebug', value: debugToggle.checked });
    });

    // Allow Enter to send
    userInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            document.getElementById('sendBtn').click();
        }
    });
</script>
</body>
</html>`;
    }
}

function getNonce() {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) text += possible.charAt(Math.floor(Math.random() * possible.length));
    return text;
}
