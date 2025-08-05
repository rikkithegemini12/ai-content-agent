import * as vscode from 'vscode';
import { FileTreeProvider, FileItem } from './fileTreeProvider';
import { GeminiService } from './geminiService';
import { WebviewProvider } from './webviewProvider';

export function activate(context: vscode.ExtensionContext) {
    const fileTreeProvider = new FileTreeProvider();
    const geminiService = new GeminiService();
    const webviewProvider = new WebviewProvider(context, fileTreeProvider, geminiService);

    // Register tree view for file selection
    const treeView = vscode.window.createTreeView('aiContextAgent.fileExplorer', {
        treeDataProvider: fileTreeProvider,
        canSelectMany: true,
        showCollapseAll: true
    });

    // Register commands
    const openPanelCommand = vscode.commands.registerCommand('aiContextAgent.openPanel', () => {
        webviewProvider.show();
    });

    const refreshFilesCommand = vscode.commands.registerCommand('aiContextAgent.refreshFiles', () => {
        fileTreeProvider.refresh();
    });

    // Register webview provider
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('aiContextAgent.panel', webviewProvider),
        openPanelCommand,
        refreshFilesCommand,
        treeView
    );

    // Auto-refresh files when workspace changes
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    watcher.onDidCreate(() => fileTreeProvider.refresh());
    watcher.onDidDelete(() => fileTreeProvider.refresh());
    context.subscriptions.push(watcher);
}

export function deactivate() {}