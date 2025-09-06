// src/geminiService.ts
import * as vscode from 'vscode';
import axios from 'axios';
import { GenerationConfig } from './interfaces';

export interface ChatMessage {
    role: 'user' | 'model' | 'system' | 'function';
    parts: any[];
}

export interface GeminiResult {
    parts: any[] | null;
    functionCalls?: any[];
    debug?: {
        requestPayload?: any;
        response?: any;
    };
}

export interface IGeminiService {
    generateResponse(
        modelName: string,
        messages: ChatMessage[],
        generationConfig: GenerationConfig | undefined,
        tools?: any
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
        generationConfig: GenerationConfig | undefined,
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
                generationConfig: generationConfig || {},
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

            const candidate = response.data?.candidates?.[0];
            
            // If there's no valid candidate or content, we should throw an error.
            if (!candidate || !candidate.content || !candidate.content.parts) {
                const finishReason = candidate?.finishReason || 'NO_CANDIDATE';
                const finishMessage = candidate?.finishMessage || 'Model returned no valid candidate.';
                throw new Error(`Model returned invalid content. Finish reason: ${finishReason}. Details: ${finishMessage}`);
            }

            const parts = candidate.content.parts;
            const functionCalls = parts.filter((p: any) => p.functionCall).map((p: any) => p.functionCall);
            const debugInfo = { requestPayload: payload, response: response.data };
            const debugMode = vscode.workspace.getConfiguration('aiContextAgent').get<boolean>('debugMode', true);

            return {
                parts: parts,
                functionCalls: functionCalls,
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