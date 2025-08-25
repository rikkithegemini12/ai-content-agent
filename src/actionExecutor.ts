// src/actionExecutor.ts
import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import * as path from 'path';
import { exec } from 'child_process';
import { IActionExecutor, AgentAction } from './interfaces';
import { WebviewProvider } from './webviewProvider';
import { DiagnosticService } from './diagnosticService'; // Импортируем сервис

// Определяем тип для операции замены
type ReplaceOperation = {
    search: string;
    replace: string;
    is_regex?: boolean;
};

export class ActionExecutor implements IActionExecutor {

    constructor(private webviewProvider: WebviewProvider) {}

    public async execute(action: AgentAction): Promise<string> {
        console.log('--- ACTION EXECUTOR: Received action ---');
        console.log('Action:', JSON.stringify(action, null, 2));
        let result: string;
        let filePathForDiagnostics: string | undefined;

        switch (action.type) {
            case 'read_file':
                result = await this.executeReadFiles(action.payload?.paths);
                break;
            case 'write_file':
                filePathForDiagnostics = action.payload?.path;
                if (!filePathForDiagnostics) return "ERROR: 'path' is required for write_file.";
                result = await this.executeFileOperation('write', filePathForDiagnostics, action.payload?.content);
                break;
            case 'create_file':
                filePathForDiagnostics = action.payload?.path;
                if (!filePathForDiagnostics) return "ERROR: 'path' is required for create_file.";
                console.log('--- ACTION EXECUTOR: Matched "create_file" case ---');
                result = await this.executeFileOperation('create', filePathForDiagnostics, action.payload?.content);
                break;
            case 'run_command':
                result = await this.executeCommand(action.payload?.command, action.payload?.cwd);
                break;
            case 'insert_content':
                filePathForDiagnostics = action.payload?.path;
                if (!filePathForDiagnostics) return "ERROR: 'path' is required for insert_content.";
                result = await this.executeInsert(filePathForDiagnostics, action.payload?.line, action.payload?.content);
                break;
            case 'search_and_replace':
                filePathForDiagnostics = action.payload?.path;
                if (!filePathForDiagnostics) return "ERROR: 'path' is required for search_and_replace.";
                result = await this.executeSearchAndReplace(filePathForDiagnostics, action.payload?.operations);
                break;
            default:
                const unknownType = (action as any).type;
                this.webviewProvider.postErrorMessage(`Unknown action type received from model: '${unknownType}'`);
                result = `ERROR: Unknown action type '${unknownType}'`;
        }

        // Если файл был изменен, добавляем диагностику
        if (filePathForDiagnostics && !result.startsWith('ERROR')) {
            result += await this.appendDiagnostics(filePathForDiagnostics);
        }

        return result;
    }
    
    private async appendDiagnostics(filePath: string): Promise<string> {
        // Даем линтеру время на анализ
        await DiagnosticService.waitForLinter();
        
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!workspaceRoot) return '';

        const absolutePath = path.normalize(path.join(workspaceRoot, filePath));
        const fileUri = vscode.Uri.file(absolutePath);
        
        const diagnostics = DiagnosticService.getDiagnosticsForFile(fileUri);
        return diagnostics || ''; // Возвращаем диагностику или пустую строку
    }

    // Обновленный метод для чтения НЕСКОЛЬКИХ файлов
    private async executeReadFiles(filePaths: string[]): Promise<string> {
        if (!Array.isArray(filePaths) || filePaths.length === 0) {
            return 'ERROR: The "paths" parameter must be a non-empty array of file paths.';
        }
        console.log(`--- FILE OPERATION: Starting 'read' for paths '${filePaths.join(', ')}' ---`);
        
        const results: string[] = [];
        for (const filePath of filePaths) {
            try {
                // Используем существующую логику для одного файла, но адаптируем ее
                const fileContent = await this.executeFileOperation('read', filePath);
                results.push(fileContent);
            } catch (error: any) {
                results.push(`ERROR: Failed to read file ${filePath}: ${error.message}`);
            }
        }
        
        // Возвращаем контент всех файлов, разделенный переносами строк
        return results.join('\n\n');
    }


    private async executeFileOperation(operation: 'read' | 'write' | 'create', filePath: string, content?: string): Promise<string> {
        console.log(`--- FILE OPERATION: Starting '${operation}' for path '${filePath}' ---`);
        try {
            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            if (!workspaceRoot) {
                console.error('!!! FILE OPERATION FAILED: No workspace folder open');
                throw new Error('No workspace folder open');
            }

            const absolutePath = path.normalize(path.join(workspaceRoot, filePath));
            if (!absolutePath.startsWith(workspaceRoot)) {
                throw new Error(`Access denied: Cannot access files outside of the workspace: ${filePath}`);
            }

            switch (operation) {
                case 'read':
                    const readContent = await fs.readFile(absolutePath, 'utf-8');
                    // Формат вывода немного изменен для ясности при чтении нескольких файлов
                    return `--- File: ${filePath} ---\n${readContent}`;
                case 'write':
                case 'create':
                    if (typeof content !== 'string') {
                        throw new Error('Content is required for write/create operations');
                    }
                    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
                    await fs.writeFile(absolutePath, content, 'utf-8');
                    vscode.commands.executeCommand('aiContextAgent.refreshFiles');
                    return `${operation === 'create' ? 'CREATE_SUCCESS' : 'WRITE_SUCCESS'}:${filePath}`;
                default:
                    throw new Error(`Unknown operation: ${operation}`);
            }
        } catch (error: any) {
            console.error(`!!! FILE OPERATION '${operation}' FAILED FOR ${filePath} !!!`, error);
            // Возвращаем ошибку в том же формате, что и успешный результат
            return `ERROR reading file ${filePath}: ${error.message}`;
        }
    }

    private async executeCommand(command: string, cwd?: string): Promise<string> {
        try {
            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            const executionDir = cwd ? path.resolve(workspaceRoot || process.cwd(), cwd) : (workspaceRoot || process.cwd());

            if (workspaceRoot && !executionDir.startsWith(workspaceRoot)) {
                throw new Error(`Access denied: Cannot execute commands outside of the workspace: ${executionDir}`);
            }

            return new Promise((resolve) => {
                exec(command, { cwd: executionDir, timeout: 60000 }, (error: any, stdout: string, stderr: string) => {
                    if (error) {
                        resolve(`COMMAND_FAILED:${command}\nError: ${error.message}\nStderr: ${stderr}`);
                    } else {
                        resolve(`COMMAND_OK:${command}\nOutput:\n${stdout}${stderr ? `\nStderr: ${stderr}` : ''}`);
                    }
                });
            });
        } catch (error: any) {
            return `ERROR:${error.message}`;
        }
    }

    private async executeInsert(filePath: string, line: number, content: string): Promise<string> {
        if (!filePath || typeof line !== 'number' || typeof content !== 'string') {
            return 'ERROR: Missing required parameters for insert_content (path, line, content).';
        }
        console.log(`--- FILE OPERATION: Starting 'insert' for path '${filePath}' at line ${line} ---`);
        try {
            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            if (!workspaceRoot) throw new Error('No workspace folder open');
            
            const absolutePath = path.normalize(path.join(workspaceRoot, filePath));
            if (!absolutePath.startsWith(workspaceRoot)) {
                throw new Error(`Access denied: Cannot access files outside of the workspace: ${filePath}`);
            }

            const originalContent = await fs.readFile(absolutePath, 'utf-8');
            const lines = originalContent.split('\n');
            
            const insertionPoint = Math.max(0, Math.min(line, lines.length));
            
            lines.splice(insertionPoint, 0, content);
            
            const newContent = lines.join('\n');
            await fs.writeFile(absolutePath, newContent, 'utf-8');
            
            return `INSERT_SUCCESS:${filePath}`;
        } catch (error: any) {
            console.error('!!! INSERT OPERATION FAILED !!!', error);
            return `ERROR:${error.message}`;
        }
    }

    // Обновленный метод для пакетной замены
    private async executeSearchAndReplace(filePath: string, operations: ReplaceOperation[]): Promise<string> {
        if (!filePath || !Array.isArray(operations) || operations.length === 0) {
            return 'ERROR: Missing required parameters for search_and_replace (path, operations).';
        }
        console.log(`--- FILE OPERATION: Starting 'search_and_replace' for path '${filePath}' ---`);
        try {
            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            if (!workspaceRoot) throw new Error('No workspace folder open');
            
            const absolutePath = path.normalize(path.join(workspaceRoot, filePath));
            if (!absolutePath.startsWith(workspaceRoot)) {
                throw new Error(`Access denied: Cannot access files outside of the workspace: ${filePath}`);
            }

            let originalContent = await fs.readFile(absolutePath, 'utf-8');
            let newContent = originalContent;
            let replacementsCount = 0;

            // Итерируемся по каждой операции
            for (const op of operations) {
                const { search, replace, is_regex = false } = op;
                if (typeof search !== 'string' || typeof replace !== 'string') {
                    // Пропускаем невалидную операцию
                    console.warn(`Skipping invalid replace operation:`, op);
                    continue;
                }
                
                let tempContent: string;
                if (is_regex) {
                    const regex = new RegExp(search, 'g');
                    tempContent = newContent.replace(regex, replace);
                } else {
                    tempContent = newContent.split(search).join(replace);
                }
                
                if (newContent !== tempContent) {
                    replacementsCount++;
                    newContent = tempContent;
                }
            }


            if (replacementsCount === 0) {
                 return `REPLACE_NO_CHANGE:${filePath}: None of the search terms were found.`;
            }

            await fs.writeFile(absolutePath, newContent, 'utf-8');
            
            return `REPLACE_SUCCESS:${filePath}: ${replacementsCount} operation(s) applied.`;
        } catch (error: any) {
            console.error('!!! SEARCH_AND_REPLACE FAILED !!!', error);
            return `ERROR:${error.message}`;
        }
    }
}