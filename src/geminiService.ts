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
    functionCall?: any;
    toolCallError?: string; // To report tool-call-specific errors without halting the loop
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
            const content = candidate?.content;
            const parts = content?.parts;
            const finishReason = candidate?.finishReason;
            const finishMessage = candidate?.finishMessage || '';

            // This block handles cases where the model stops for a specific reason WITHOUT producing content.
            // This is where MALFORMED_FUNCTION_CALL is caught.
            if ((!Array.isArray(parts) || parts.length === 0) && finishReason) {
                let errorText = `Model returned an unexpected response. Finish reason: ${finishReason}.`;

                // If it's a malformed call, we'll return a specific error object
                // that the orchestrator can use to inform the model, instead of crashing.
                if (finishReason === 'MALFORMED_FUNCTION_CALL') {
                    errorText = `The model attempted to call a function with an invalid format.`;
                    if (finishMessage) {
                        errorText += `\nDetails: ${finishMessage}`;
                    }
                    console.error(errorText, response.data);
                    // Return the special error, don't throw
                    return { parts: null, toolCallError: errorText };
                }

                if (finishMessage) {
                    errorText += `\nDetails: ${finishMessage}`;
                }
                console.error(errorText, response.data);
                throw new Error(errorText); // For other errors, we still throw
            }
            
            // This block handles cases where the response is empty for other, unknown reasons.
            if (!Array.isArray(parts) || parts.length === 0) {
                const errorText = `Model returned an unexpected or empty response format.`;
                console.error(errorText, response.data);
                throw new Error(errorText);
            }

            const debugInfo = { requestPayload: payload, response: response.data };
            const debugMode = vscode.workspace.getConfiguration('aiContextAgent').get<boolean>('debugMode', true);

            const functionCallPart = parts.find(p => p.functionCall);
            const functionCall = functionCallPart ? functionCallPart.functionCall : undefined;

            return {
                parts: parts,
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