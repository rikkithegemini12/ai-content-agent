// src/extension.ts
import * as vscode from 'vscode';
import { FileTreeProvider } from './fileTreeProvider';
import { GeminiService, IGeminiService } from './geminiService';
import { GeminiCliService } from './geminiCliService';
import { WebviewProvider } from './webviewProvider';
import { ActionExecutor } from './actionExecutor';
import { PromptBuilderService } from './promptBuilderService';
import { AgentOrchestrator } from './agentOrchestrator';
import { ChatSessionManager } from './chatSessionManager'; // Импортируем менеджер сессий

export function activate(context: vscode.ExtensionContext) {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders) {
        vscode.window.showInformationMessage("AI Context Agent requires an open folder to work.");
        return;
    }
    const workspaceRoot = workspaceFolders[0].uri.fsPath;

    // --- Инициализация сервисов ---
    
    // 1. Создаем менеджер сессий, который будет хранить историю чатов
    const sessionManager = new ChatSessionManager(context.workspaceState);

    const fileTreeProvider = new FileTreeProvider(workspaceRoot);
    const promptBuilder = new PromptBuilderService();
    let geminiService: IGeminiService = new GeminiService(); // Начальный сервис API

    // 2. Создаем WebviewProvider.
    const webviewProvider = new WebviewProvider(context);
    
    // 3. ActionExecutor зависит от WebviewProvider для отправки сообщений в UI.
    const actionExecutor = new ActionExecutor(webviewProvider);

    // 4. Создаем главный оркестратор со всеми зависимостями, включая новый менеджер сессий.
    const orchestrator = new AgentOrchestrator(
        promptBuilder,
        geminiService,
        fileTreeProvider,
        actionExecutor,
        webviewProvider,
        sessionManager // Передаем менеджер сессий
    );

    // 5. Передаем оркестратор и менеджер сессий в webview.
    webviewProvider.setOrchestrator(orchestrator);
    webviewProvider.setSessionManager(sessionManager);

    // --- Логика обновления сервиса API ---
    const updateGeminiService = () => {
        const config = vscode.workspace.getConfiguration('aiContextAgent');
        const authMethod = config.get<string>('authMethod');

        if (authMethod === 'geminiCli') {
            try {
                geminiService = new GeminiCliService();
                console.log('AI Context Agent: Using Gemini CLI authentication.');
            } catch (e: any) {
                vscode.window.showErrorMessage(`Failed to initialize Gemini CLI service: ${e.message}. Falling back to API Key.`);
                geminiService = new GeminiService();
            }
        } else {
            geminiService = new GeminiService();
            console.log('AI Context Agent: Using API Key authentication.');
        }
        // Обновляем сервис в оркестраторе
        orchestrator.updateGeminiService(geminiService);
    };

    updateGeminiService();

    // Слушаем изменения конфигурации
    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('aiContextAgent.authMethod')) {
            updateGeminiService();
            vscode.window.showInformationMessage('AI Context Agent: Authentication method updated.');
        } else if (
            e.affectsConfiguration('aiContextAgent.geminiCliCredPath') ||
            e.affectsConfiguration('aiContextAgent.geminiCliProjectId')
        ) {
            // Если используется GeminiCliService, обновляем его конфигурацию
            if (geminiService instanceof GeminiCliService) {
                geminiService.updateConfiguration();
                vscode.window.showInformationMessage('AI Context Agent: Gemini CLI settings updated.');
            }
        }
    }));

    // --- Регистрация команд и представлений ---
    const treeView = vscode.window.createTreeView('aiContextAgent.fileExplorer', {
        treeDataProvider: fileTreeProvider,
        canSelectMany: false,
        showCollapseAll: true
    });
    
    context.subscriptions.push(vscode.commands.registerCommand('aiContextAgent.toggleFile', (item: any) => {
        fileTreeProvider.toggleFileSelection(item);
    }));
    
    treeView.onDidChangeSelection(e => {
        if (e.selection && e.selection.length > 0) {
            const item = e.selection[0];
            if (!item.isDirectory) {
                fileTreeProvider.toggleFileSelection(item);
            }
        }
    });

    const openPanelCommand = vscode.commands.registerCommand('aiContextAgent.openPanel', () => {
        vscode.commands.executeCommand('aiContextAgent.panel.focus');
    });

    const refreshFilesCommand = vscode.commands.registerCommand('aiContextAgent.refreshFiles', () => {
        fileTreeProvider.refresh();
    });

    const selectAllCommand = vscode.commands.registerCommand('aiContextAgent.selectAllFiles', () => {
        fileTreeProvider.selectAll();
    });

    const deselectAllCommand = vscode.commands.registerCommand('aiContextAgent.deselectAllFiles', () => {
        fileTreeProvider.deselectAll();
    });

    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('aiContextAgent.panel', webviewProvider),
        openPanelCommand,
        refreshFilesCommand,
        selectAllCommand,
        deselectAllCommand,
        treeView
    );

    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    watcher.onDidCreate(() => fileTreeProvider.refresh());
    watcher.onDidDelete(() => fileTreeProvider.refresh());
    const gitignoreWatcher = vscode.workspace.createFileSystemWatcher('**/.gitignore');
    gitignoreWatcher.onDidChange(() => fileTreeProvider.refresh());

    context.subscriptions.push(watcher, gitignoreWatcher);
}

export function deactivate() {}