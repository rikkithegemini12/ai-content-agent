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

    public async generateResponse(
        modelName: string,
        userMessage: string,
        rolePrompt: string | undefined,
        temperature: number | undefined,
        fileTreeString: string,
        fileContents?: { path: string; content: string }[],
        history?: ChatMessage[]
    ): Promise<GeminiResult> {
        if (!this.apiKey) {
            throw new Error('Gemini API key not configured (aiContextAgent.geminiApiKey).');
        }

        try {
            const userParts: { text: string }[] = [];

            userParts.push({ text: `This is the file structure of the project:\n\`\`\`\n${fileTreeString}\`\`\`` });

            if (fileContents && fileContents.length > 0) {
                let contentText = '\nHere is the content of the currently selected files:\n';
                for (const f of fileContents) {
                    const normalizedPath = f.path.replace(/\\/g, '/');
                    contentText += `\n--- ${normalizedPath} ---\n${f.content}\n`;
                }
                userParts.push({ text: contentText });
            } else {
                userParts.push({ text: '\nNo files are currently selected. You can request to read files using the `read_file` action.' });
            }

            userParts.push({ text: `\nMy request is: "${userMessage}"\n\nPlease provide your response as a single JSON object.` });

            const payload: any = {
                contents: [],
                generationConfig: {
                    responseMimeType: "application/json",
                    temperature: typeof temperature === 'number' ? temperature : 0.7,
                    topP: 0.95,
                    topK: 40,
                    maxOutputTokens: 8192,
                },
                // NOTE: The user requested `thinkingConfig`. This is a feature of the Vertex AI SDK/API
                // and is not available in the `generativelanguage.googleapis.com` REST API endpoint.
                // Therefore, it is omitted here.
            };

            if (rolePrompt) {
                payload.systemInstruction = {
                    parts: [{ text: rolePrompt }]
                };
            }

            if (history && history.length > 0) {
                payload.contents.push(...history);
            }

            payload.contents.push({
                role: 'user',
                parts: userParts
            });

            const url = `${this.baseUrl}/${modelName}:generateContent?key=${this.apiKey}`;

            const response = await axios.post(url, payload, {
                headers: { 'Content-Type': 'application/json' },
                timeout: 120000 // Increased timeout for complex agentic generation
            });

            let text = '';
            if (response.data?.candidates?.[0]?.content?.parts?.[0]?.text) {
                text = response.data.candidates[0].content.parts[0].text;
            } else {
                const errorText = `Error: Model returned an unexpected response format. Raw data: ${JSON.stringify(response.data)}`;
                console.error(errorText);
                text = JSON.stringify({
                    actions: [{
                        type: 'message',
                        payload: { text: errorText }
                    }]
                });
            }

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