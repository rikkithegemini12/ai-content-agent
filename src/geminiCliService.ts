// src/geminiCliService.ts
import { OAuth2Client } from 'google-auth-library';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { IGeminiService, GeminiResult, ChatMessage } from './geminiService';
import * as vscode from 'vscode';
import { GenerationConfig } from './interfaces';

// --- Константы ---
const OAUTH_CLIENT_ID = '681255809395-oo8ft2oprdrnp9e3aqf6av3hmdib135j.apps.googleusercontent.com';
const OAUTH_CLIENT_SECRET = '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';
const OAUTH_REDIRECT_URI = 'http://localhost:45289';
const CODE_ASSIST_ENDPOINT = 'https://cloudcode-pa.googleapis.com';
const CODE_ASSIST_API_VERSION = 'v1internal';

// --- Типы данных для API (упрощенные) ---
interface OAuthCredentials {
    access_token: string;
    refresh_token: string;
    token_type: string;
    expiry_date: number;
}

interface GenerateContentRequest {
    model: string;
    project: string;
    request: {
        contents: ChatMessage[];
        generationConfig?: GenerationConfig;
        systemInstruction?: {
            parts: { text: string }[];
        };
        tools?: any;
    };
}

export class GeminiCliService implements IGeminiService {
    private authClient: OAuth2Client;
    private projectId: string | null = null;
    private credentials: OAuthCredentials | null = null;
    private credPath: string;

    constructor() {
        this.authClient = new OAuth2Client(OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET, OAUTH_REDIRECT_URI);
        this.credPath = path.join(os.homedir(), '.gemini', 'oauth_creds.json');
    }

    public async generateResponse(
        modelName: string,
        messages: ChatMessage[],
        generationConfig: GenerationConfig | undefined,
        tools?: any
    ): Promise<GeminiResult> {
        await this.ensureAuthenticated();
        const projectId = await this.discoverProjectId();

        const systemInstruction = messages.find(m => m.role === 'system');
        const otherMessages = messages.filter(m => m.role !== 'system');

        const payload: GenerateContentRequest = {
            model: modelName,
            project: projectId,
            request: {
                contents: otherMessages,
                generationConfig: generationConfig || {},
            }
        };

        if (systemInstruction) {
             payload.request.systemInstruction = {
                parts: systemInstruction.parts
            };
        }

        if (tools) {
            payload.request.tools = tools;
        }

        try {
            const response = await this.callEndpoint("generateContent", payload, "json");
            
            const candidate = response.data?.response?.candidates?.[0];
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
            console.error("Gemini API generateContent error:", error);
            throw new Error(`Ошибка API Gemini: ${error.message}`);
        }
    }

    private async loadOAuthCredentials(): Promise<void> {
        try {
            const credData = await fs.readFile(this.credPath, 'utf-8');
            this.credentials = JSON.parse(credData);
            if (this.credentials) {
                this.authClient.setCredentials({
                    access_token: this.credentials.access_token,
                    refresh_token: this.credentials.refresh_token,
                    expiry_date: this.credentials.expiry_date,
                });
            }
        } catch (error: any) {
            throw new Error('Не удалось загрузить учетные данные Gemini CLI. Убедитесь, что вы вошли в систему через `gemini auth login`.');
        }
    }

    private async ensureAuthenticated(): Promise<void> {
        if (!this.credentials) {
            await this.loadOAuthCredentials();
        }
        if (this.credentials && this.credentials.expiry_date < Date.now() + 60000) {
            try {
                const { credentials } = await this.authClient.refreshAccessToken();
                if (credentials.access_token) {
                    this.credentials = {
                        access_token: credentials.access_token,
                        refresh_token: credentials.refresh_token || this.credentials.refresh_token,
                        token_type: credentials.token_type || 'Bearer',
                        expiry_date: credentials.expiry_date || Date.now() + 3600000,
                    };
                    await fs.writeFile(this.credPath, JSON.stringify(this.credentials, null, 2));
                    this.authClient.setCredentials(this.credentials);
                }
            } catch (error: any) {
                throw new Error(`Ошибка обновления токена Gemini CLI: ${error.message}`);
            }
        }
    }

    private async callEndpoint(method: string, body: any, responseType: 'json' | 'stream' = 'json', params?: Record<string, string>): Promise<any> {
        try {
            return await this.authClient.request({
                url: `${CODE_ASSIST_ENDPOINT}/${CODE_ASSIST_API_VERSION}:${method}`,
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                params,
                responseType,
                data: body,
                timeout: 120000,
            });
        } catch (error: any) {
            if (error.response?.status === 401) {
                await this.ensureAuthenticated();
                return this.callEndpoint(method, body, responseType, params);
            }
            throw error;
        }
    }

    private async discoverProjectId(): Promise<string> {  
        if (this.projectId) {
            return this.projectId;
        }
        const fallbackProjectId = "vasiliy-467708";
        try {
            const res = await this.callEndpoint("loadCodeAssist", {
                cloudaicompanionProject: "default",
                metadata: { pluginType: "GEMINI" }
            }, 'json');
            this.projectId = res.data?.cloudaicompanionProject || fallbackProjectId;
        } catch (error) {
            this.projectId = fallbackProjectId;
        }
        return this.projectId!;
    }
}