// src/geminiService.ts
import * as vscode from 'vscode';
import axios from 'axios';

export interface ChatMessage {
    role: 'user' | 'model' | 'system'; // Добавляем 'system'
    parts: { text: string }[];
}

export interface GeminiResult {
    text: string;
    debug?: {
        requestPayload?: any;
        response?: any;
    };
}

// Интерфейс теперь описывает только одну обязанность - генерацию ответа.
export interface IGeminiService {
    generateResponse(
        modelName: string,
        messages: ChatMessage[],
        temperature: number | undefined,
    ): Promise<GeminiResult>;
}

export class GeminiService implements IGeminiService {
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
        messages: ChatMessage[],
        temperature: number | undefined,
    ): Promise<GeminiResult> {
        if (!this.apiKey) {
            throw new Error('Gemini API key not configured (aiContextAgent.geminiApiKey).');
        }

        try {
            // Системный промпт теперь передается внутри messages.
            // Мы должны извлечь его и поместить в `systemInstruction`.
            const systemInstruction = messages.find(m => m.role === 'system');
            const otherMessages = messages.filter(m => m.role !== 'system');
            
            const payload: any = {
                contents: otherMessages,
                generationConfig: {
                    responseMimeType: "application/json",
                    temperature: typeof temperature === 'number' ? temperature : 0.7,
                    topP: 0.95,
                    topK: 40,
                    maxOutputTokens: 65536,
                },
            };

            if (systemInstruction) {
                payload.systemInstruction = {
                    parts: systemInstruction.parts
                };
            }
            
            const url = `${this.baseUrl}/${modelName}:generateContent?key=${this.apiKey}`;

            const response = await axios.post(url, payload, {
                headers: { 'Content-Type': 'application/json' },
                timeout: 120000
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
}