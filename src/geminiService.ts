// src/geminiService.ts
import * as vscode from 'vscode';
import axios from 'axios';

export interface ChatMessage {
    role: 'user' | 'model';
    parts: { text: string }[];
}

export interface GeminiResult {
    text: string;
    debug?: {
        requestPayload?: any;
        response?: any;
    };
}

export class GeminiService {
    private apiKey: string = '';
    private readonly baseUrl = 'https://generativelanguage.googleapis.com/v1beta/models';

    constructor() {
        this.updateApiKey();

        // Listen for configuration changes for API key
        vscode.workspace.onDidChangeConfiguration((e) => {
            if (e.affectsConfiguration('aiContextAgent.geminiApiKey')) {
                this.updateApiKey();
            }
        });
    }

    private updateApiKey(): void {
        const config = vscode.workspace.getConfiguration('aiContextAgent');
        this.apiKey = config.get<string>('geminiApiKey', '') || '';
    }

    /**
     * Генерация ответа от модели. modelName — например "gemini-2.0" или ваша модель.
     * rolePrompt — системный промпт (role.prompt), temperature — из роли.
     * fileContents — опционально: массив { path, content } для включения в контекст.
     * history — опционально: предыдущие сообщения (ChatMessage[])
     */
    public async generateResponse(
        modelName: string,
        userMessage: string,
        rolePrompt: string | undefined,
        temperature: number | undefined,
        fileContents?: { path: string; content: string }[],
        history?: ChatMessage[]
    ): Promise<GeminiResult> {
        if (!this.apiKey) {
            throw new Error('Gemini API key not configured (aiContextAgent.geminiApiKey).');
        }

        try {
            // Формируем большой контекст — системный промпт + файлы + пользовательское сообщение
            let contextText = '';

            if (rolePrompt) {
                contextText += `System: ${rolePrompt}\n\n`;
            }

            if (fileContents && fileContents.length > 0) {
                contextText += 'ProjectFiles:\n';
                for (const f of fileContents) {
                    const normalizedPath = f.path.replace(/\\/g, '/');
                    contextText += `\n--- ${normalizedPath} ---\n${f.content}\n`;
                }
                contextText += '\n';
            }

            contextText += `User: ${userMessage}`;

            // Сборка payload под Gemini API
            const payload: any = {
                contents: [
                    {
                        role: 'user',
                        parts: [{ text: contextText }]
                    }
                ],
                generationConfig: {
                    temperature: typeof temperature === 'number' ? temperature : 0.7,
                    topK: 40,
                    topP: 0.95,
                    maxOutputTokens: 4096
                }
            };

            // Если передана история — конкатенируем (простая стратегия)
            if (history && history.length > 0) {
                payload.contents = [...history.map(h => ({ role: h.role, parts: h.parts })), payload.contents[0]];
            }

            const url = `${this.baseUrl}/${modelName}:generateContent?key=${this.apiKey}`;

            const response = await axios.post(url, payload, {
                headers: { 'Content-Type': 'application/json' },
                timeout: 60000
            });

            // Попытка извлечь текст ответа
            let text = '';
            if (response.data?.candidates && response.data.candidates.length > 0) {
                const candidate = response.data.candidates[0];
                if (candidate?.content?.parts && candidate.content.parts.length > 0) {
                    text = candidate.content.parts.map((p: any) => p.text).join('\n');
                } else if (typeof candidate === 'string') {
                    text = candidate;
                } else {
                    text = JSON.stringify(candidate).slice(0, 1000);
                }
            } else if (response.data?.output?.[0]?.content?.[0]?.text) {
                // на случай другого формата ответа
                text = response.data.output[0].content[0].text;
            } else {
                text = JSON.stringify(response.data).slice(0, 1000);
            }

            // Возвращаем текст и debug-информацию
            const debugConfig = vscode.workspace.getConfiguration('aiContextAgent').get<boolean>('debugMode', true);

            if (debugConfig) {
                return {
                    text,
                    debug: {
                        requestPayload: payload,
                        response: response.data
                    }
                };
            }

            return { text };
        } catch (error: any) {
            if (error.response) {
                throw new Error(`Gemini API error: ${error.response.status} - ${error.response.data?.error?.message || JSON.stringify(error.response.data)}`);
            } else if (error.request) {
                throw new Error('Network error: Unable to reach Gemini API');
            } else {
                throw new Error(`Error: ${error.message}`);
            }
        }
    }

    // Реюз существующих утилит для операций с файлами/командами
    public async executeFileOperation(operation: 'read' | 'write' | 'create', filePath: string, content?: string): Promise<string> {
        try {
            const fs = require('fs').promises;
            const path = require('path');

            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            if (!workspaceRoot) {
                throw new Error('No workspace folder open');
            }

            const absolutePath = path.isAbsolute(filePath) ? filePath : path.join(workspaceRoot, filePath);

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
                    return `${operation === 'create' ? 'CREATE_SUCCESS' : 'WRITE_SUCCESS'}:${filePath}`;
                default:
                    throw new Error(`Unknown operation: ${operation}`);
            }
        } catch (error: any) {
            return `ERROR:${error.message}`;
        }
    }

    public async executeCommand(command: string, cwd?: string): Promise<string> {
        try {
            const { exec } = require('child_process');
            const path = require('path');

            const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
            const executionDir = cwd ? path.resolve(workspaceRoot || process.cwd(), cwd) : (workspaceRoot || process.cwd());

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
