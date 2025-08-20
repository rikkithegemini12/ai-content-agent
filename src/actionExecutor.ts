// src/actionExecutor.ts
import * as vscode from 'vscode';
import * as fs from 'fs/promises';
import * as path from 'path';
import { exec } from 'child_process';
import { IActionExecutor, AgentAction } from './interfaces';
import { WebviewProvider } from './webviewProvider';

export class ActionExecutor implements IActionExecutor {

    constructor(private webviewProvider: WebviewProvider) {}

    public async execute(action: AgentAction): Promise<string> {
        console.log('--- ACTION EXECUTOR: Received action ---');
        console.log('Action:', JSON.stringify(action, null, 2));
        switch (action.type) {
            case 'read_file':
                return this.executeFileOperation('read', action.payload?.path);
            case 'write_file':
                return this.executeFileOperation('write', action.payload?.path, action.payload?.content);
            case 'create_file':
                console.log('--- ACTION EXECUTOR: Matched "create_file" case ---');
                return this.executeFileOperation('create', action.payload?.path, action.payload?.content);
            case 'run_command':
                return this.executeCommand(action.payload?.command, action.payload?.cwd);
            // case 'message':
            //     this.webviewProvider.postModelMessage(action.payload?.text ?? action.explanation ?? '');
            //     return `MESSAGE_SENT: User has been notified.`;
            // case 'noop':
            //     return 'NOOP: No operation performed. Task is considered complete.';
            default:
                const unknownType = (action as any).type;
                this.webviewProvider.postErrorMessage(`Unknown action type received from model: '${unknownType}'`);
                return `ERROR: Unknown action type '${unknownType}'`;
        }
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
                    return `READ_SUCCESS:${filePath}\n${readContent}`;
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
            console.error('!!! FILE OPERATION FAILED IN CATCH BLOCK !!!');
            console.error(error);
            return `ERROR:${error.message}`;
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
}