// src/webviewProvider.ts
import * as vscode from 'vscode';
import { AgentOrchestrator } from './agentOrchestrator';
import { RoleConfig, ChatSession } from './interfaces';
import { ChatSessionManager } from './chatSessionManager';

export type UIState = {
    isBusy: boolean;
    showContinueButton?: boolean;
};

export class WebviewProvider implements vscode.WebviewViewProvider {
    public static readonly viewId = 'aiContextAgent.panel';

    private webview?: vscode.Webview;
    private orchestrator?: AgentOrchestrator;
    private sessionManager?: ChatSessionManager;
    private activeSessionId: string | null = null;

    constructor(private context: vscode.ExtensionContext) {}

    public setOrchestrator(orchestrator: AgentOrchestrator) {
        this.orchestrator = orchestrator;
    }

    public setSessionManager(sessionManager: ChatSessionManager) {
        this.sessionManager = sessionManager;
    }

    public setActiveChat(session: ChatSession | null) {
        this.activeSessionId = session ? session.id : null;
        this.webview?.postMessage({ command: 'setActiveChat', session });
    }
    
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
                if (!this.orchestrator || !this.sessionManager) return;

                switch (message.command) {
                    case 'getInitialState':
                        await this.sendInitialState();
                        break;
                    case 'sendMessage':
                        // NOTE: This is now handled by the local echo function for debugging
                        // await this.orchestrator.processUserRequest(message.text, message.selectedRole, message.selectedPreset, message.debugMode, this.activeSessionId);
                        break;
                    case 'continue':
                        if (this.activeSessionId) {
                            await this.orchestrator.continueSession(this.activeSessionId);
                        }
                        break;
                    case 'newChat':
                        this.setActiveChat(null);
                        this.webview?.postMessage({ command: 'switchToView', view: 'chat' });
                        break;
                    case 'switchChat':
                        const session = await this.sessionManager.getSession(message.sessionId);
                        if(session) {
                            this.setActiveChat(session);
                        }
                        this.webview?.postMessage({ command: 'switchToView', view: 'chat' });
                        break;
                     case 'deleteChat':
                        await this.sessionManager.deleteSession(message.sessionId);
                        if (this.activeSessionId === message.sessionId) {
                           this.setActiveChat(null);
                        }
                        await this.sendChatHistory();
                        break;
                    case 'updateDebugMode':
                        await vscode.workspace.getConfiguration('aiContextAgent').update('debugMode', message.value, vscode.ConfigurationTarget.Global);
                        this.postSystemMessage(`Debug mode set to ${message.value}`);
                        break;
                }
            } catch (err: any) {
                this.postErrorMessage(err.message || String(err));
            }
        });
    }

    private async sendInitialState(): Promise<void> {
        const config = vscode.workspace.getConfiguration('aiContextAgent');
        const roles = config.get<Record<string, RoleConfig>>('roles', {});
        const debugMode = config.get<boolean>('debugMode', true);
        this.webview?.postMessage({ command: 'initialState', roles, debugMode });
        await this.sendChatHistory();
    }

    public async sendChatHistory(): Promise<void> {
        if (!this.sessionManager) return;
        const sessions = await this.sessionManager.getAllSessions();
        this.webview?.postMessage({ command: 'updateHistory', sessions });
    }

    public postUserMessage(text: string) { this.webview?.postMessage({ command: 'addMessage', message: { from: 'user', text } }); }
    public postModelMessage(text: string) { this.webview?.postMessage({ command: 'addMessage', message: { from: 'model', text, isMarkdown: true } }); }
    public postThought(text: string) { this.webview?.postMessage({ command: 'addMessage', message: { from: 'thought', text, isMarkdown: true } }); }
    public postSystemMessage(text: string, isMarkdown: boolean = false) { this.webview?.postMessage({ command: 'addMessage', message: { from: 'system', text, isMarkdown } }); }
    public postErrorMessage(text: string) { this.webview?.postMessage({ command: 'addMessage', message: { from: 'error', text } }); }
    public postModelOrThought(text: string, isThought: boolean) {
        if (isThought) {
            this.postThought(text);
        } else {
            this.postModelMessage(text);
        }
    }

    public updateUIState(state: UIState) {
        this.webview?.postMessage({ command: 'updateState', state });
    }

    private getWebviewContent(webview: vscode.Webview, extensionUri: vscode.Uri): string {
        const nonce = getNonce();
        const toolkitUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'node_modules', '@vscode', 'webview-ui-toolkit', 'dist', 'toolkit.js'));
        const markdownItUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'markdown-it.min.js'));
        const codiconsUri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'node_modules', '@vscode/codicons', 'dist', 'codicon.css'));


return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};">
    <script type="module" nonce="${nonce}" src="${toolkitUri}"></script>
    <script nonce="${nonce}" src="${markdownItUri}"></script>
    <link href="${codiconsUri}" rel="stylesheet" />
    <title>AI Context Agent</title>
    <style>
        body, html { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; color: var(--vscode-editor-foreground); background-color: var(--vscode-editor-background); font-family: var(--vscode-font-family); }
        .root-container { display: flex; flex-direction: column; height: 100vh; }
        
        .title-bar { display: flex; padding: 4px 8px; align-items: center; border-bottom: 1px solid var(--vscode-sideBar-border, var(--vscode-editorGroup-border)); }
        .title-bar h3 { margin: 0; font-size: 1em; flex-grow: 1; }
        .title-bar-actions { display: flex; gap: 4px; }

        .view { display: none; flex-direction: column; flex-grow: 1; min-height: 0; }
        .view.active { display: flex; }

        /* Chat View */
        #chat-view .header { display: flex; gap: 8px; padding: 8px; align-items: center; border-bottom: 1px solid var(--vscode-sideBar-border, var(--vscode-editorGroup-border)); }
        #chat-view .header vscode-dropdown { min-width: 120px; }
        #chat-view .header .controls { margin-left: auto; display: flex; gap: 8px; align-items: center; }
        #chat-view .chat-container { flex-grow: 1; overflow-y: auto; padding: 8px; }
        #chat-view .input-area { display: flex; padding: 8px; gap: 8px; border-top: 1px solid var(--vscode-sideBar-border, var(--vscode-editorGroup-border)); align-items: flex-start; }
        
        /* History View */
        #history-view { padding: 8px; overflow-y: auto; }
        .history-item { display: flex; justify-content: space-between; align-items: center; padding: 8px 12px; cursor: pointer; border-radius: 4px; margin-bottom: 4px; }
        .history-item:hover { background-color: var(--vscode-list-hoverBackground); }
        .history-item-title { flex-grow: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .history-item-date { font-size: 0.8em; opacity: 0.7; margin-left: 16px; }
        .history-item-actions { display: none; }
        .history-item:hover .history-item-actions { display: block; }

        /* Common message styles */
        .message { margin-bottom: 12px; white-space: pre-wrap; word-wrap: break-word; }
        .message strong { display: block; margin-bottom: 4px; font-size: 0.8em; opacity: 0.8; }
        .message.user { background-color: var(--vscode-list-activeSelectionBackground); padding: 8px; border-radius: 4px; }
        .message.model { background-color: var(--vscode-input-background); padding: 8px; border-radius: 4px; }
        .message.system, .message.error { padding: 4px 8px; font-size: 0.9em; opacity: 0.8; border-left: 3px solid var(--vscode-editorWarning-foreground); }
        .message.error { border-left-color: var(--vscode-editorError-foreground); color: var(--vscode-editorError-foreground); }
        .message.thought details { border: 1px solid var(--vscode-editorWidget-border); border-radius: 4px; }
        .message.thought summary { cursor: pointer; padding: 4px 8px; background-color: var(--vscode-editorWidget-background); opacity: 0.8; }
        .message.thought .thought-content { padding: 8px; }

        vscode-text-area { flex-grow: 1; width: 100%; }
        .action-buttons { display: flex; flex-direction: column; gap: 8px; }
        .hidden { display: none; }
        pre { background-color: var(--vscode-textBlockQuote-background); border: 1px solid var(--vscode-textBlockQuote-border); padding: 10px; border-radius: 4px; overflow-x: auto; }
        code { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-editor-font-size); }
        p > code { background-color: var(--vscode-textCodeBlock-background); padding: 2px 4px; border-radius: 3px; }
    </style>
</head>
<body>
    <div class="root-container">
        <div class="title-bar">
            <h3>AI Context Agent</h3>
            <div class="title-bar-actions">
                <vscode-button id="newChatBtn" appearance="icon" title="New Chat"><span class="codicon codicon-add"></span></vscode-button>
                <vscode-button id="historyBtn" appearance="icon" title="History"><span class="codicon codicon-history"></span></vscode-button>
            </div>
        </div>

        <!-- Chat View -->
        <div id="chat-view" class="view active">
            <div class="header">
                <vscode-dropdown id="roleSelect"></vscode-dropdown>
                <vscode-dropdown id="presetSelect"></vscode-dropdown>
                <div class="controls">
                    <vscode-checkbox id="debugToggle">DEBUG</vscode-checkbox>
                </div>
            </div>
            <div class="chat-container" id="chat"></div>
            <div class="input-area">
                <vscode-text-area id="userInput" placeholder="Your request..." rows="3"></vscode-text-area>
                <div class="action-buttons">
                    <vscode-button id="sendBtn" appearance="primary">Send</vscode-button>
                    <vscode-button id="continueBtn" appearance="primary" class="hidden">Continue</vscode-button>
                </div>
            </div>
        </div>

        <!-- History View -->
        <div id="history-view" class="view">
            <!-- History items will be rendered here by JS -->
        </div>
    </div>

    <script nonce="${nonce}">
        const md = window.markdownit({ html: false, linkify: true, typographer: true });
        const vscode = acquireVsCodeApi();
        
        let rolesData = {};
        let activeSessionId = null;
        window.chatSessions = [];

        // Element refs
        const chatView = document.getElementById('chat-view');
        const historyView = document.getElementById('history-view');
        const chatContainer = document.getElementById('chat');
        const roleSelect = document.getElementById('roleSelect');
        const presetSelect = document.getElementById('presetSelect');
        const debugToggle = document.getElementById('debugToggle');
        const userInput = document.getElementById('userInput');
        const sendBtn = document.getElementById('sendBtn');
        const continueBtn = document.getElementById('continueBtn');
        const newChatBtn = document.getElementById('newChatBtn');
        const historyBtn = document.getElementById('historyBtn');

        // Event Listeners
        window.addEventListener('message', event => {
            const msg = event.data;
            switch(msg.command) {
                case 'initialState':
                    rolesData = msg.roles;
                    populateRoles(rolesData);
                    debugToggle.checked = msg.debugMode;
                    break;
                case 'addMessage': addMessage(msg.message); break;
                case 'updateState': updateUI(msg.state); break;
                case 'updateHistory': renderHistory(msg.sessions); break;
                case 'setActiveChat': handleSetActiveChat(msg.session); break;
                case 'switchToView': switchToView(msg.view); break;
            }
        });
        
        newChatBtn.addEventListener('click', () => vscode.postMessage({ command: 'newChat' }));
        historyBtn.addEventListener('click', () => switchToView('history'));
        sendBtn.addEventListener('click', sendMessage);
        continueBtn.addEventListener('click', () => vscode.postMessage({ command: 'continue' }));
        debugToggle.addEventListener('change', () => vscode.postMessage({ command: 'updateDebugMode', value: debugToggle.checked }));
        roleSelect.addEventListener('change', updatePresets);
        userInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (!continueBtn.classList.contains('hidden')) {
                    continueBtn.click();
                } else {
                    sendMessage();
                }
            }
        });

        // Functions
        function switchToView(viewName) {
            if (viewName === 'history') {
                chatView.classList.remove('active');
                historyView.classList.add('active');
            } else {
                historyView.classList.remove('active');
                chatView.classList.add('active');
            }
        }

        function handleSetActiveChat(session) {
            chatContainer.innerHTML = '';
            if (session) {
                activeSessionId = session.id;
                session.messages.forEach(addMessage);
                // Update role/preset dropdowns to match session
                if(session.roleKey) roleSelect.value = session.roleKey;
                updatePresets();
                if(session.presetKey) presetSelect.value = session.presetKey;
            } else {
                activeSessionId = null;
            }
        }
        
        function renderHistory(sessions) {
            if (sessions) window.chatSessions = sessions;
            const currentSessions = window.chatSessions || [];
            historyView.innerHTML = ''; // Clear previous list
            if (currentSessions.length === 0) {
                historyView.innerHTML = '<p>No chat history yet.</p>';
                return;
            }
            currentSessions.forEach(session => {
                const item = document.createElement('div');
                item.className = 'history-item';
                item.dataset.sessionId = session.id;
                
                const title = document.createElement('div');
                title.className = 'history-item-title';
                title.textContent = session.title;
                
                const date = document.createElement('div');
                date.className = 'history-item-date';
                date.textContent = new Date(session.createdAt).toLocaleDateString();

                const actions = document.createElement('div');
                actions.className = 'history-item-actions';
                const deleteBtn = document.createElement('vscode-button');
                deleteBtn.setAttribute('appearance', 'icon');
                deleteBtn.setAttribute('title', 'Delete Chat');
                deleteBtn.innerHTML = '<span class="codicon codicon-trash"></span>';
                deleteBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    vscode.postMessage({ command: 'deleteChat', sessionId: session.id });
                });
                actions.appendChild(deleteBtn);

                item.appendChild(title);
                item.appendChild(date);
                item.appendChild(actions);

                item.addEventListener('click', () => vscode.postMessage({ command: 'switchChat', sessionId: session.id }));
                historyView.appendChild(item);
            });
        }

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
            updatePresets();
        }

        function updatePresets() {
            const selectedRoleKey = roleSelect.value;
            const role = rolesData[selectedRoleKey];
            presetSelect.innerHTML = '';
            if (role && role.presets) {
                for (const key in role.presets) {
                    const option = document.createElement('vscode-option');
                    option.value = key;
                    option.textContent = key;
                    presetSelect.appendChild(option);
                }
            } else {
                 presetSelect.innerHTML = '<vscode-option value="">(no presets)</vscode-option>';
            }
        }

        function addMessage(message) {
            const div = document.createElement('div');
            const from = message.from || message.role;
            div.className = 'message ' + from;
            let contentHtml = '';
            const textContent = message.text || (message.parts && message.parts[0].text) || '';

            if (from === 'thought') {
                contentHtml = \`<details><summary>Model's thoughts</summary><div class="thought-content">\${md.render(textContent)}</div></details>\`;
            } else {
                const strong = document.createElement('strong');
                strong.textContent = from.toUpperCase();
                div.appendChild(strong);
                contentHtml = (from === 'model' || (from === 'system' && message.isMarkdown)) 
                    ? md.render(textContent) 
                    : textContent.replace(/</g, "<").replace(/>/g, ">");
            }
            
            const contentContainer = document.createElement('div');
            contentContainer.innerHTML = contentHtml;
            div.appendChild(contentContainer);
            chatContainer.appendChild(div);
            chatContainer.scrollTop = chatContainer.scrollHeight;
        }

        function updateUI(state) {
            const isBusy = state.isBusy;
            const showContinue = state.showContinueButton;
            sendBtn.disabled = isBusy;
            userInput.disabled = isBusy;
            sendBtn.classList.toggle('hidden', showContinue);
            continueBtn.classList.toggle('hidden', !showContinue);
        }
        
        function sendMessage() {
            //const text = userInput.value; // Не обрезаем текст для чистоты теста
            //if (!text) return;

            // --- ВРЕМЕННАЯ ЛОГИКА ДЛЯ ОТЛАДКИ ---
            // Прямой вывод в webview для тестирования рендеринга.
            
            // Выводим как 'user' сообщение (должно быть обычным текстом)
            //addMessage({ from: 'user', text: 'RAW INPUT:\n' + text });

            // Выводим как 'model' сообщение (будет обработано markdown-it)
            //addMessage({ from: 'model', text: 'MARKDOWN RENDERED:\n' + text, isMarkdown: true });
            


            // Старая нормальная логика отправки 
            const text = userInput.value.trim();
            if (!text || !roleSelect.value || !presetSelect.value) return;
            vscode.postMessage({
                command: 'sendMessage',
                text: text,
                selectedRole: roleSelect.value,
                selectedPreset: presetSelect.value,
                debugMode: debugToggle.checked
            });


            userInput.value = '';
        }

        // Initial load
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