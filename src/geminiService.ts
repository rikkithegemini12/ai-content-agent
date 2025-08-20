// src/geminiService.ts
import * as vscode from 'vscode';
import axios from 'axios';

export interface ChatMessage {
    role: 'user' | 'model' | 'system' | 'function';
    parts: any[]; // Делаем более гибким для поддержки functionCall/functionResponse
}

export interface GeminiResult {
    text: string;
    functionCall?: any; // Поле для возврата вызова функции
    debug?: {
        requestPayload?: any;
        response?: any;
    };
}

// Интерфейс теперь описывает поддержку инструментов
export interface IGeminiService {
    generateResponse(
        modelName: string,
        messages: ChatMessage[],
        temperature: number | undefined,
        tools?: any // Добавляем опциональный параметр для инструментов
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
        tools?: any
    ): Promise<GeminiResult> {
        if (!this.apiKey) {
            throw new Error('Gemini API key not configured (aiContextAgent.geminiApiKey).');
        }

        try {
            const systemInstruction = messages.find(m => m.role === 'system');
            const otherMessages = messages.filter(m => m.role !== 'system');
            
            const payload: any = {
                contents: otherMessages,
                generationConfig: {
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

            if (tools) {
                payload.tools = tools;
            }
            
            const url = `${this.baseUrl}/${modelName}:generateContent?key=${this.apiKey}`;

            const response = await axios.post(url, payload, {
                headers: { 'Content-Type': 'application/json' },
                timeout: 120000
            });

            const content = response.data?.candidates?.[0]?.content;
            const parts = content?.parts;
            const debugInfo = { requestPayload: payload, response: response.data };
            const debugMode = vscode.workspace.getConfiguration('aiContextAgent').get<boolean>('debugMode', true);

            if (!Array.isArray(parts) || parts.length === 0) {
                const errorText = `Error: Model returned an unexpected or empty response format.`;
                console.error(errorText, response.data);
                return { text: `{"message": "${errorText}"}` };
            }

            // Ищем вызов функции в ЛЮБОЙ из частей ответа
            const functionCallPart = parts.find(p => p.functionCall);
            const functionCall = functionCallPart ? functionCallPart.functionCall : undefined;

            // Собираем ВЕСЬ текст из всех частей ответа
            const combinedText = parts
                .map(p => p.text || '')
                .join('')
                .trim();

            // Возвращаем объект, который может содержать и текст, и вызов функции
            return {
                text: combinedText,
                functionCall: functionCall,
                debug: debugMode ? debugInfo : undefined
            };

        } catch (error: any) {
            if (error.response) {
                console.error("Gemini API Error Response:", error.response.data);
                throw new Error(`Gemini API error: ${error.response.status} - ${error.response.data?.error?.message || JSON.stringify(error.response.data)}`);
            } else if (error.request) {
                throw new Error('Network error: Unable to reach Gemini API');
            } else {
                throw new Error(`Error: ${error.message}`);
            }
        }
    }
}