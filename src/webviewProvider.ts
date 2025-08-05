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
            await this.handleMessage(message);
        });
    }

    show(): void {
        if (this.webview) {
            vscode.commands.executeCommand('workbench.view.extension.aiContextAgent');
        }
    }

    private async handleMessage(message: any): Promise<void> {
        switch (message.command) {
            case 'sendMessage':
                await this.handleSendMessage(message);
                break;
            case 'getPrompts':
                await this.sendPrompts();
                break;
            case 'getSelectedFiles':
                await this.sendSelectedFiles();
                break;
            case 'toggleFile':
                this.fileTreeProvider.toggleFileSelection(message.filePath);
                await this.sendSelectedFiles();
                break;
            case 'clearHistory':
                this.chatHistory = [];
                this.webview?.postMessage({ command: 'historyCleared' });
                break;
        }
    }

    private async handleSendMessage(message: any): Promise<void> {
        try {
            const { text, selectedPrompt } = message;
            
            this.webview?.postMessage({ 
                command: 'messageStatus', 
                status: 'Generating response...' 
            });

            // Get selected files content
            const fileContents = await this.fileTreeProvider.getSelectedFilesContent();
            
            // Get system prompt
            const config = vscode.workspace.getConfiguration('aiContextAgent');
            const prompts = config.get<Record<string, string>>('prompts', {});
            const systemPrompt = selectedPrompt && prompts[selectedPrompt] ? prompts[selectedPrompt] : undefined;

            // Generate response
            const response = await this.geminiService.generateResponse(
                text,
                systemPrompt,
                fileContents,
                this.chatHistory
            );

            // Add to history
            this.chatHistory.push(
                { role: 'user', parts: [{ text }] },
                { role: 'model', parts: [{ text: response }] }
            );

            // Send response to webview
            this.webview?.postMessage({
                command: 'messageReceived',
                message: {
                    text: response,
                    isUser: false,
                    timestamp: new Date().toISOString()
                }
            });

            // Check if response contains file operations or commands
            await this.handleAgentActions(response);

        } catch (error: any) {
            this.webview?.postMessage({
                command: 'messageError',
                error: error.message
            });
        }
    }

    private async handleAgentActions(response: string): Promise<void> {
        // Simple pattern matching for file operations and commands
        const fileOperationRegex = /```(?:file|create|write):(.*?)\n([\s\S]*?)```/gi;
        const commandRegex = /```(?:command|shell|bash|cmd):(.*?)\n([\s\S]*?)```/gi;

        let match;

        // Handle file operations
        while ((match = fileOperationRegex.exec(response)) !== null) {
            const filePath = match[1].trim();
            const content = match[2].trim();
            
            try {
                const result = await this.geminiService.executeFileOperation('create', filePath, content);
                this.webview?.postMessage({
                    command: 'actionResult',
                    result: result
                });
            } catch (error: any) {
                this.webview?.postMessage({
                    command: 'actionError',
                    error: `File operation failed: ${error.message}`
                });
            }
        }

        // Handle commands
        while ((match = commandRegex.exec(response)) !== null) {
            const command = match[2].trim();
            
            try {
                const result = await this.geminiService.executeCommand(command);
                this.webview?.postMessage({
                    command: 'actionResult',
                    result: result
                });
            } catch (error: any) {
                this.webview?.postMessage({
                    command: 'actionError',
                    error: `Command execution failed: ${error.message}`
                });
            }
        }
    }

    private async sendPrompts(): Promise<void> {
        const config = vscode.workspace.getConfiguration('aiContextAgent');
        const prompts = config.get<Record<string, string>>('prompts', {});
        
        this.webview?.postMessage({
            command: 'promptsReceived',
            prompts: prompts
        });
    }

    private async sendSelectedFiles(): Promise<void> {
        const selectedFiles = this.fileTreeProvider.getSelectedFiles();
        
        this.webview?.postMessage({
            command: 'selectedFilesReceived',
            files: selectedFiles
        });
    }

    private getWebviewContent(): string {
        return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>AI Context Agent</title>
    <style>
        body {
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size);
            color: var(--vscode-foreground);
            background-color: var(--vscode-editor-background);
            margin: 0;
            padding: 20px;
            box-sizing: border-box;
        }
        
        .container {
            max-width: 100%;
            height: calc(100vh - 40px);
            display: flex;
            flex-direction: column;
        }
        
        .header {
            margin-bottom: 20px;
        }
        
        .prompt-selector {
            margin-bottom: 15px;
        }
        
        .prompt-selector select {
            background-color: var(--vscode-input-background);
            color: var(--vscode-input-foreground);
            border: 1px solid var(--vscode-input-border);
            padding: 8px;
            border-radius: 3px;
            width: 100%;
        }
        
        .files-section {
            margin-bottom: 15px;
        }
        
        .files-list {
            background-color: var(--vscode-input-background);
            border: 1px solid var(--vscode-input-border);
            border-radius: 3px;
            padding: 10px;
            max-height: 150px;
            overflow-y: auto;
        }
        
        .file-item {
            display: flex;
            align-items: center;
            margin-bottom: 5px;
            font-size: 12px;
        }
        
        .file-item input[type="checkbox"] {
            margin-right: 8px;
        }
        
        .chat-container {
            flex: 1;
            display: flex;
            flex-direction: column;
            border: 1px solid var(--vscode-input-border);
            border-radius: 3px;
            overflow: hidden;
        }
        
        .messages {
            flex: 1;
            overflow-y: auto;
            padding: 15px;
            background-color: var(--vscode-editor-background);
        }
        
        .message {
            margin-bottom: 15px;
            padding: 10px;
            border-radius: 5px;
            word-wrap: break-word;
        }
        
        .message.user {
            background-color: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            margin-left: 20px;
        }
        
        .message.assistant {
            background-color: var(--vscode-input-background);
            border: 1px solid var(--vscode-input-border);
        }
        
        .message pre {
            background-color: var(--vscode-textCodeBlock-background);
            padding: 10px;
            border-radius: 3px;
            overflow-x: auto;
            white-space: pre-wrap;
        }
        
        .input-container {
            padding: 15px;
            background-color: var(--vscode-input-background);
            border-top: 1px solid var(--vscode-input-border);
            display: flex;
            gap: 10px;
        }
        
        .input-container textarea {
            flex: 1;
            background-color: var(--vscode-input-background);
            color: var(--vscode-input-foreground);
            border: 1px solid var(--vscode-input-border);
            border-radius: 3px;
            padding: 10px;
            resize: vertical;
            min-height: 80px;
            font-family: inherit;
        }
        
        .input-container button {
            background-color: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            border: none;
            border-radius: 3px;
            padding: 10px 20px;
            cursor: pointer;
            white-space: nowrap;
        }
        
        .input-container button:hover {
            background-color: var(--vscode-button-hoverBackground);
        }
        
        .input-container button:disabled {
            opacity: 0.5;
            cursor: not-allowed;
        }
        
        .status {
            padding: 10px;
            font-style: italic;
            color: var(--vscode-descriptionForeground);
        }
        
        .error {
            color: var(--vscode-errorForeground);
            background-color: var(--vscode-inputValidation-errorBackground);
            border: 1px solid var(--vscode-inputValidation-errorBorder);
            padding: 10px;
            border-radius: 3px;
            margin-bottom: 10px;
        }
        
        .controls {
            display: flex;
            gap: 10px;
            margin-bottom: 15px;
        }
        
        .controls button {
            background-color: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
            border: none;
            border-radius: 3px;
            padding: 6px 12px;
            cursor: pointer;
            font-size: 12px;
        }
        
        .controls button:hover {
            background-color: var(--vscode-button-secondaryHoverBackground);
        }
    </style>
</head>
<body>
    <div class="container">
        <div class="header">
            <h3>AI Context Agent</h3>
            
            <div class="prompt-selector">
                <select id="promptSelect">
                    <option value="">Select prompt type...</option>
                </select>
            </div>
            
            <div class="files-section">
                <h4>Selected Files for Context:</h4>
                <div class="files-list" id="filesList">
                    <div>No files selected</div>
                </div>
            </div>
            
            <div class="controls">
                <button onclick="clearHistory()">Clear History</button>
                <button onclick="refreshFiles()">Refresh Files</button>
            </div>
        </div>
        
        <div class="chat-container">
            <div class="messages" id="messages"></div>
            <div class="input-container">
                <textarea id="messageInput" placeholder="Enter your message or task for the AI agent..."></textarea>
                <button id="sendButton" onclick="sendMessage()">Send</button>
            </div>
        </div>
    </div>

    <script>
        const vscode = acquireVsCodeApi();
        let selectedFiles = [];
        let prompts = {};

        window.addEventListener('load', () => {
            vscode.postMessage({ command: 'getPrompts' });
            vscode.postMessage({ command: 'getSelectedFiles' });
        });

        window.addEventListener('message', event => {
            const message = event.data;
            
            switch (message.command) {
                case 'promptsReceived':
                    updatePromptSelector(message.prompts);
                    break;
                case 'selectedFilesReceived':
                    updateFilesList(message.files);
                    break;
                case 'messageReceived':
                    addMessage(message.message);
                    document.getElementById('sendButton').disabled = false;
                    break;
                case 'messageStatus':
                    showStatus(message.status);
                    break;
                case 'messageError':
                    showError(message.error);
                    document.getElementById('sendButton').disabled = false;
                    break;
                case 'actionResult':
                    addActionResult(message.result);
                    break;
                case 'actionError':
                    showError(message.error);
                    break;
                case 'historyCleared':
                    document.getElementById('messages').innerHTML = '';
                    break;
            }
        });

        function updatePromptSelector(promptsData) {
            prompts = promptsData;
            const select = document.getElementById('promptSelect');
            select.innerHTML = '<option value="">Select prompt type...</option>';
            
            for (const [key, value] of Object.entries(prompts)) {
                const option = document.createElement('option');
                option.value = key;
                option.textContent = key.charAt(0).toUpperCase() + key.slice(1);
                select.appendChild(option);
            }
        }

        function updateFilesList(files) {
            selectedFiles = files;
            const filesList = document.getElementById('filesList');
            
            if (files.length === 0) {
                filesList.innerHTML = '<div>No files selected</div>';
                return;
            }
            
            filesList.innerHTML = files.map(file => {
                const fileName = file.split('/').pop() || file;
                return '<div class="file-item"><input type="checkbox" checked onchange="toggleFile(\\'' + file + '\\')"><span title="' + file + '">' + fileName + '</span></div>';
            }).join('');
        }

        function toggleFile(filePath) {
            vscode.postMessage({
                command: 'toggleFile',
                filePath: filePath
            });
        }

        function sendMessage() {
            const input = document.getElementById('messageInput');
            const promptSelect = document.getElementById('promptSelect');
            const text = input.value.trim();
            
            if (!text) return;
            
            addMessage({
                text: text,
                isUser: true,
                timestamp: new Date().toISOString()
            });
            
            input.value = '';
            document.getElementById('sendButton').disabled = true;
            
            vscode.postMessage({
                command: 'sendMessage',
                text: text,
                selectedPrompt: promptSelect.value
            });
        }

        function addMessage(message) {
            const messages = document.getElementById('messages');
            const messageDiv = document.createElement('div');
            messageDiv.className = 'message ' + (message.isUser ? 'user' : 'assistant');
            
            let content = message.text;
            
            content = content.replace(/\`\`\`(\\w+):(.*?)\\n([\\s\\S]*?)\`\`\`/g, 
                '<strong>$1: $2</strong><pre><code>$3</code></pre>'
            );
            content = content.replace(/\`\`\`(\\w+)?\\n([\\s\\S]*?)\`\`\`/g, 
                '<pre><code>$2</code></pre>'
            );
            content = content.replace(/\`([^\`]+)\`/g, '<code>$1</code>');
            
            content = content.replace(/\\n/g, '<br>');
            
            messageDiv.innerHTML = content;
            messages.appendChild(messageDiv);
            messages.scrollTop = messages.scrollHeight;
        }

        function addActionResult(result) {
            const messages = document.getElementById('messages');
            const messageDiv = document.createElement('div');
            messageDiv.className = 'message assistant';
            messageDiv.innerHTML = '<strong>Action Result:</strong><br><pre>' + result + '</pre>';
            messages.appendChild(messageDiv);
            messages.scrollTop = messages.scrollHeight;
        }

        function showStatus(status) {
            const messages = document.getElementById('messages');
            const statusDiv = document.createElement('div');
            statusDiv.className = 'status';
            statusDiv.textContent = status;
            statusDiv.id = 'currentStatus';
            
            const oldStatus = document.getElementById('currentStatus');
            if (oldStatus) {
                oldStatus.remove();
            }
            
            messages.appendChild(statusDiv);
            messages.scrollTop = messages.scrollHeight;
        }

        function showError(error) {
            const messages = document.getElementById('messages');
            const errorDiv = document.createElement('div');
            errorDiv.className = 'error';
            errorDiv.textContent = 'Error: ' + error;
            messages.appendChild(errorDiv);
            messages.scrollTop = messages.scrollHeight;
            
            const status = document.getElementById('currentStatus');
            if (status) {
                status.remove();
            }
        }

        function clearHistory() {
            vscode.postMessage({ command: 'clearHistory' });
        }

        function refreshFiles() {
            vscode.postMessage({ command: 'getSelectedFiles' });
        }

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