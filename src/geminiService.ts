import * as vscode from 'vscode';
import axios from 'axios';

export interface ChatMessage {
    role: 'user' | 'model';
    parts: { text: string }[];
}

export class GeminiService {
    private apiKey: string = '';
    private readonly apiUrl = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash-exp:generateContent';

    constructor() {
        this.updateApiKey();
        
        // Listen for configuration changes
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('aiContextAgent.geminiApiKey')) {
                this.updateApiKey();
            }
        });
    }

    private updateApiKey(): void {
        const config = vscode.workspace.getConfiguration('aiContextAgent');
        this.apiKey = config.get<string>('geminiApiKey', '');
    }

    async generateResponse(
        prompt: string,
        systemPrompt?: string,
        fileContents?: { path: string; content: string }[],
        history?: ChatMessage[]
    ): Promise<string> {
        if (!this.apiKey) {
            throw new Error('Gemini API key not configured. Please set it in settings.');
        }

        try {
            // Build context
            let contextText = '';
            
            if (systemPrompt) {
                contextText += `System: ${systemPrompt}\n\n`;
            }

            if (fileContents && fileContents.length > 0) {
                contextText += 'Project Files:\n';
                for (const file of fileContents) {
                    contextText += `\n--- ${file.path} ---\n${file.content}\n`;
                }
                contextText += '\n';
            }

            contextText += `User Request: ${prompt}`;

            // Prepare request payload
            const payload = {
                contents: [
                    {
                        role: 'user',
                        parts: [{ text: contextText }]
                    }
                ],
                generationConfig: {
                    temperature: 0.7,
                    topK: 40,
                    topP: 0.95,
                    maxOutputTokens: 8192,
                }
            };

            // Add history if provided
            if (history && history.length > 0) {
                payload.contents = [...history, payload.contents[0]];
            }

            const response = await axios.post(`${this.apiUrl}?key=${this.apiKey}`, payload, {
                headers: {
                    'Content-Type': 'application/json',
                },
                timeout: 60000
            });

            if (response.data.candidates && response.data.candidates.length > 0) {
                const candidate = response.data.candidates[0];
                if (candidate.content && candidate.content.parts && candidate.content.parts.length > 0) {
                    return candidate.content.parts[0].text;
                }
            }

            throw new Error('No response generated from Gemini API');
        } catch (error: any) {
            if (error.response) {
                throw new Error(`Gemini API error: ${error.response.status} - ${error.response.data?.error?.message || 'Unknown error'}`);
            } else if (error.request) {
                throw new Error('Network error: Unable to reach Gemini API');
            } else {
                throw new Error(`Error: ${error.message}`);
            }
        }
    }

    async executeFileOperation(operation: 'read' | 'write' | 'create', filePath: string, content?: string): Promise<string> {
        try {
            const fs = require('fs').promises;
            const path = require('path');
            
            // Resolve absolute path
            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            if (!workspaceRoot) {
                throw new Error('No workspace folder open');
            }
            
            const absolutePath = path.isAbsolute(filePath) ? filePath : path.join(workspaceRoot, filePath);
            
            switch (operation) {
                case 'read':
                    const readContent = await fs.readFile(absolutePath, 'utf-8');
                    return `File content read successfully from ${filePath}:\n${readContent}`;
                    
                case 'write':
                case 'create':
                    if (!content) {
                        throw new Error('Content is required for write/create operations');
                    }
                    
                    // Ensure directory exists
                    const dir = path.dirname(absolutePath);
                    await fs.mkdir(dir, { recursive: true });
                    
                    await fs.writeFile(absolutePath, content, 'utf-8');
                    
                    // Refresh VS Code to show the new/updated file
                    if (operation === 'create') {
                        vscode.workspace.openTextDocument(vscode.Uri.file(absolutePath));
                    }
                    
                    return `File ${operation === 'create' ? 'created' : 'updated'} successfully: ${filePath}`;
                    
                default:
                    throw new Error(`Unknown operation: ${operation}`);
            }
        } catch (error: any) {
            return `Error performing ${operation} operation on ${filePath}: ${error.message}`;
        }
    }

    async executeCommand(command: string, cwd?: string): Promise<string> {
        try {
            const { exec } = require('child_process');
            const path = require('path');
            
            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            const executionDir = cwd ? path.resolve(workspaceRoot || process.cwd(), cwd) : (workspaceRoot || process.cwd());
            
            return new Promise((resolve, reject) => {
                exec(command, { cwd: executionDir, timeout: 30000 }, (error: any, stdout: string, stderr: string) => {
                    if (error) {
                        resolve(`Command failed: ${command}\nError: ${error.message}\nStderr: ${stderr}`);
                    } else {
                        resolve(`Command executed successfully: ${command}\nOutput:\n${stdout}${stderr ? `\nStderr: ${stderr}` : ''}`);
                    }
                });
            });
        } catch (error: any) {
            return `Error executing command "${command}": ${error.message}`;
        }
    }
}