import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

export class FileItem extends vscode.TreeItem {
    public isSelected: boolean = false;
    
    constructor(
        public readonly label: string,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState,
        public readonly resourceUri: vscode.Uri,
        public readonly isDirectory: boolean = false
    ) {
        super(label, collapsibleState);
        
        this.contextValue = isDirectory ? 'directory' : 'file';
        this.tooltip = this.resourceUri.fsPath;
        
        if (!isDirectory) {
            this.command = {
                command: 'vscode.open',
                title: 'Open',
                arguments: [this.resourceUri]
            };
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
    private fileCache: Map<string, FileItem[]> = new Map();

    constructor() {}

    refresh(): void {
        this.fileCache.clear();
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: FileItem): vscode.TreeItem {
        // Update checkbox state
        if (!element.isDirectory) {
            element.checkboxState = this.selectedFiles.has(element.resourceUri.fsPath) 
                ? vscode.TreeItemCheckboxState.Checked 
                : vscode.TreeItemCheckboxState.Unchecked;
        }
        return element;
    }

    async getChildren(element?: FileItem): Promise<FileItem[]> {
        if (!vscode.workspace.workspaceFolders) {
            return [];
        }

        const workspaceRoot = vscode.workspace.workspaceFolders[0].uri.fsPath;
        const targetPath = element ? element.resourceUri.fsPath : workspaceRoot;
        
        // Check cache
        if (this.fileCache.has(targetPath)) {
            return this.fileCache.get(targetPath)!;
        }

        try {
            const items = await this.getDirectoryContents(targetPath);
            this.fileCache.set(targetPath, items);
            return items;
        } catch (error) {
            console.error('Error reading directory:', error);
            return [];
        }
    }

    private async getDirectoryContents(dirPath: string): Promise<FileItem[]> {
        const config = vscode.workspace.getConfiguration('aiContextAgent');
        const excludePatterns = config.get<string[]>('excludePatterns', []);
        
        const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
        const items: FileItem[] = [];

        for (const entry of entries) {
            const fullPath = path.join(dirPath, entry.name);
            const relativePath = path.relative(vscode.workspace.workspaceFolders![0].uri.fsPath, fullPath);
            
            // Check exclude patterns
            if (this.shouldExclude(relativePath, excludePatterns)) {
                continue;
            }

            const uri = vscode.Uri.file(fullPath);
            const isDirectory = entry.isDirectory();
            
            const item = new FileItem(
                entry.name,
                isDirectory ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
                uri,
                isDirectory
            );

            items.push(item);
        }

        // Sort: directories first, then files
        return items.sort((a, b) => {
            if (a.isDirectory && !b.isDirectory) return -1;
            if (!a.isDirectory && b.isDirectory) return 1;
            return a.label.localeCompare(b.label);
        });
    }

    private shouldExclude(relativePath: string, patterns: string[]): boolean {
        return patterns.some(pattern => {
            const regex = new RegExp(pattern.replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*'));
            return regex.test(relativePath);
        });
    }

    toggleFileSelection(filePath: string): void {
        if (this.selectedFiles.has(filePath)) {
            this.selectedFiles.delete(filePath);
        } else {
            this.selectedFiles.add(filePath);
        }
        this._onDidChangeTreeData.fire();
    }

    getSelectedFiles(): string[] {
        return Array.from(this.selectedFiles);
    }

    setSelectedFiles(files: string[]): void {
        this.selectedFiles = new Set(files);
        this._onDidChangeTreeData.fire();
    }

    async getSelectedFilesContent(): Promise<{ path: string; content: string }[]> {
        const config = vscode.workspace.getConfiguration('aiContextAgent');
        const maxFileSize = config.get<number>('maxFileSize', 50000);
        const result: { path: string; content: string }[] = [];

        for (const filePath of this.selectedFiles) {
            try {
                const stats = await fs.promises.stat(filePath);
                if (stats.size > maxFileSize) {
                    result.push({
                        path: filePath,
                        content: `[File too large: ${stats.size} bytes, max: ${maxFileSize} bytes]`
                    });
                    continue;
                }

                const content = await fs.promises.readFile(filePath, 'utf-8');
                const relativePath = path.relative(vscode.workspace.workspaceFolders![0].uri.fsPath, filePath);
                result.push({
                    path: relativePath,
                    content: content
                });
            } catch (error) {
                result.push({
                    path: filePath,
                    content: `[Error reading file: ${error}]`
                });
            }
        }

        return result;
    }
}