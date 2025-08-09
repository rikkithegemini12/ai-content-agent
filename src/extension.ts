// src/extension.ts

import * as vscode from 'vscode';
import { FileTreeProvider, FileItem } from './fileTreeProvider';
import { GeminiService } from './geminiService';
import { WebviewProvider } from './webviewProvider';

export function activate(context: vscode.ExtensionContext) {
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (!workspaceFolders) {
        vscode.window.showInformationMessage("AI Context Agent requires an open folder to work.");
        return;
    }
    const workspaceRoot = workspaceFolders[0].uri.fsPath;

    const fileTreeProvider = new FileTreeProvider(workspaceRoot);
    const geminiService = new GeminiService();
    const webviewProvider = new WebviewProvider(context, fileTreeProvider, geminiService);

    // Register tree view
    const treeView = vscode.window.createTreeView('aiContextAgent.fileExplorer', {
        treeDataProvider: fileTreeProvider,
        canSelectMany: false, // Мы управляем выбором через чекбоксы
        showCollapseAll: true
    });
    
    // Команда для клика по элементу дерева (включает/выключает чекбокс)
    context.subscriptions.push(vscode.commands.registerCommand('aiContextAgent.toggleFile', (item: FileItem) => {
        fileTreeProvider.toggleFileSelection(item);
    }));
    
    // Привязываем команду к клику на элементе, если это файл
    treeView.onDidCollapseElement(e => { /* ... */ });
    treeView.onDidExpandElement(e => { /* ... */ });
    treeView.onDidChangeSelection(e => {
        if (e.selection && e.selection.length > 0) {
            const item = e.selection[0];
            if (!item.isDirectory) {
                fileTreeProvider.toggleFileSelection(item);
            }
        }
    });

    // Register commands
    const openPanelCommand = vscode.commands.registerCommand('aiContextAgent.openPanel', () => {
        //webviewProvider.show();
        vscode.commands.executeCommand('aiContextAgent.panel.focus');
    });

    const refreshFilesCommand = vscode.commands.registerCommand('aiContextAgent.refreshFiles', () => {
        fileTreeProvider.refresh();
    });

    // ADD: Register new commands
    const selectAllCommand = vscode.commands.registerCommand('aiContextAgent.selectAllFiles', () => {
        fileTreeProvider.selectAll();
    });

    const deselectAllCommand = vscode.commands.registerCommand('aiContextAgent.deselectAllFiles', () => {
        fileTreeProvider.deselectAll();
    });

    // Register webview provider and commands
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('aiContextAgent.panel', webviewProvider),
        openPanelCommand,
        refreshFilesCommand,
        selectAllCommand,    // ADD
        deselectAllCommand,  // ADD
        treeView
    );

    // Auto-refresh files when workspace changes
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    watcher.onDidCreate(() => fileTreeProvider.refresh());
    watcher.onDidDelete(() => fileTreeProvider.refresh());
    // Также обновляем при изменении .gitignore
    const gitignoreWatcher = vscode.workspace.createFileSystemWatcher('**/.gitignore');
    gitignoreWatcher.onDidChange(() => fileTreeProvider.refresh());

    context.subscriptions.push(watcher, gitignoreWatcher);
}

export function deactivate() {}