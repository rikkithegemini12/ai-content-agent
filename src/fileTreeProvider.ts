// src/fileTreeProvider.ts

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import ignore, { Ignore } from 'ignore';

// Определяем тип для узла дерева, чтобы избежать ошибок 'unknown'
type TreeNode = {
    name: string;
    children: Map<string, TreeNode>;
    isFile: boolean;
};

export class FileItem extends vscode.TreeItem {
    constructor(
        public readonly label: string,
        public readonly resourceUri: vscode.Uri,
        public readonly isDirectory: boolean,
        public isSelected: boolean,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState
    ) {
        super(label, collapsibleState);
        this.tooltip = this.resourceUri.fsPath;
        this.contextValue = isDirectory ? 'directory' : 'file';

        if (!isDirectory) {
            this.checkboxState = isSelected
                ? vscode.TreeItemCheckboxState.Checked
                : vscode.TreeItemCheckboxState.Unchecked;
        }

        this.iconPath = isDirectory
            ? new vscode.ThemeIcon('folder')
            : vscode.ThemeIcon.File;
    }
}

export class FileTreeProvider implements vscode.TreeDataProvider<FileItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<FileItem | undefined | null | void> = new vscode.EventEmitter<FileItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<FileItem | undefined | null | void> = this._onDidChangeTreeData.event;

    private selectedFiles: Set<string> = new Set();
    private allFiles: string[] = [];

    constructor(private workspaceRoot: string) {
        this.refresh();
    }

    refresh(): void {
        this.populateFilesAndSelectByDefault();
    }

    getTreeItem(element: FileItem): vscode.TreeItem {
        return element;
    }

    async getChildren(element?: FileItem): Promise<FileItem[]> {
        if (!this.workspaceRoot) {
            vscode.window.showInformationMessage('No folder or workspace opened');
            return [];
        }

        const dirPath = element ? element.resourceUri.fsPath : this.workspaceRoot;
        const ig = this.getIgnoreRules();

        const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
        const items: FileItem[] = [];

        for (const entry of entries) {
            const fullPath = path.join(dirPath, entry.name);
            const relativePath = path.relative(this.workspaceRoot, fullPath);

            if (ig.ignores(relativePath)) {
                continue;
            }

            const isDirectory = entry.isDirectory();
            const isSelected = this.selectedFiles.has(fullPath);
            const collapsibleState = isDirectory
                ? vscode.TreeItemCollapsibleState.Collapsed
                : vscode.TreeItemCollapsibleState.None;

            items.push(new FileItem(entry.name, vscode.Uri.file(fullPath), isDirectory, isSelected, collapsibleState));
        }

        return items.sort((a, b) => {
            if (a.isDirectory !== b.isDirectory) {
                return a.isDirectory ? -1 : 1;
            }
            return a.label.localeCompare(b.label);
        });
    }

    private getIgnoreRules(): Ignore {
        const config = vscode.workspace.getConfiguration('aiContextAgent');
        const customExcludePatterns = config.get<string[]>('customExcludePatterns', []);

        const ig = ignore();

        const gitignorePath = path.join(this.workspaceRoot, '.gitignore');
        if (fs.existsSync(gitignorePath)) {
            ig.add(fs.readFileSync(gitignorePath).toString());
        }

        ig.add(customExcludePatterns);
        
        // Добавим стандартные исключения, которые всегда полезны
        ig.add(['.git/', '.vscode/']);

        return ig;
    }

    private async populateFilesAndSelectByDefault(): Promise<void> {
        this.allFiles = await this.findAllFiles(this.workspaceRoot, this.getIgnoreRules());
        // По умолчанию больше не выбираем все файлы, чтобы не перегружать контекст
        //this.selectedFiles.clear();
        this.selectedFiles = new Set(this.allFiles); //все таки выбираем
        this._onDidChangeTreeData.fire();
    }

    private async findAllFiles(dir: string, ig: Ignore): Promise<string[]> {
        let results: string[] = [];
        const list = await fs.promises.readdir(dir, { withFileTypes: true });

        for (const file of list) {
            const fullPath = path.join(dir, file.name);
            const relativePath = path.relative(this.workspaceRoot, fullPath);

            if (ig.ignores(relativePath)) {
                continue;
            }

            if (file.isDirectory()) {
                results = results.concat(await this.findAllFiles(fullPath, ig));
            } else {
                results.push(fullPath);
            }
        }
        return results;
    }

    toggleFileSelection(item: FileItem): void {
        const filePath = item.resourceUri.fsPath;
        if (this.selectedFiles.has(filePath)) {
            this.selectedFiles.delete(filePath);
        } else {
            this.selectedFiles.add(filePath);
        }
        this._onDidChangeTreeData.fire();
    }

    selectAll(): void {
        this.selectedFiles = new Set(this.allFiles);
        this._onDidChangeTreeData.fire();
    }

    deselectAll(): void {
        this.selectedFiles.clear();
        this._onDidChangeTreeData.fire();
    }

    private buildTreeFromPaths(filePaths: string[]): string {
        const root: TreeNode = { name: path.basename(this.workspaceRoot), children: new Map(), isFile: false };
        const relativePaths = filePaths.map(f => path.relative(this.workspaceRoot, f));

        for (const filePath of relativePaths) {
            const parts = filePath.split(path.sep);
            let currentNode: TreeNode = root;
            for (let i = 0; i < parts.length; i++) {
                const part = parts[i];
                if (!currentNode.children.has(part)) {
                    const isFile = i === parts.length - 1;
                    currentNode.children.set(part, { name: part, children: new Map(), isFile });
                }
                currentNode = currentNode.children.get(part)!;
            }
        }

        function buildTree(node: TreeNode, prefix = ''): string {
            let result = '';
            const children = Array.from(node.children.values()).sort((a, b) => {
                if (a.isFile !== b.isFile) {
                    return a.isFile ? 1 : -1; // directories first
                }
                return a.name.localeCompare(b.name);
            });
            children.forEach((child, index) => {
                const isLast = index === children.length - 1;
                const connector = isLast ? '└── ' : '├── ';
                const newPrefix = prefix + (isLast ? '    ' : '│   ');
                result += `${prefix}${connector}${child.name}\n`;
                if (child.children.size > 0) {
                    result += buildTree(child, newPrefix);
                }
            });
            return result;
        }
        
        return `${root.name}/\n` + buildTree(root);
    }

    public generateSelectedFileTreeString(): string {
        if (this.selectedFiles.size === 0) {
            return "No files selected for context.\n";
        }
        return this.buildTreeFromPaths(Array.from(this.selectedFiles));
    }

    public generateFullFileTreeString(): string {
        if (this.allFiles.length === 0) {
            return "No files found in project.\n";
        }
        return this.buildTreeFromPaths(this.allFiles);
    }

    async getSelectedFilesContent(): Promise<{ path: string; content: string }[]> {
        const config = vscode.workspace.getConfiguration('aiContextAgent');
        const maxFileSize = config.get<number>('maxFileSize', 5000000); // в байтах
        const result: { path: string; content: string }[] = [];

        const sortedFiles = Array.from(this.selectedFiles).sort();

        for (const filePath of sortedFiles) {
            try {
                const stats = await fs.promises.stat(filePath);
                if (stats.size > maxFileSize) {
                    result.push({
                        path: path.relative(this.workspaceRoot, filePath),
                        content: `[File too large: ${stats.size} bytes, max: ${maxFileSize} bytes]`
                    });
                    continue;
                }

                const content = await fs.promises.readFile(filePath, 'utf-8');
                result.push({
                    path: path.relative(this.workspaceRoot, filePath),
                    content: content
                });
            } catch (error: any) {
                result.push({
                    path: path.relative(this.workspaceRoot, filePath),
                    content: `[Error reading file: ${error.message}]`
                });
            }
        }
        return result;
    }
}