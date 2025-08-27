// src/agentOrchestrator.ts
import * as vscode from 'vscode';
import { IPromptBuilder, IActionExecutor, PromptContext, AgentAction, RoleConfig, PresetConfig } from './interfaces';
import { IGeminiService, ChatMessage } from './geminiService';
import { FileTreeProvider } from './fileTreeProvider';
import { WebviewProvider } from './webviewProvider';
import { availableTools } from './tools';

interface AgentSession {
    messages: ChatMessage[];
    preset: PresetConfig;
    debugMode: boolean;
    turn: number;
    pendingToolCall: any | null;
    currentDirectory: string;
}

export class AgentOrchestrator {
    
    private currentSession: AgentSession | null = null;

    constructor(
        private promptBuilder: IPromptBuilder,
        private geminiService: IGeminiService,
        private fileTreeProvider: FileTreeProvider,
        private actionExecutor: IActionExecutor,
        private webviewProvider: WebviewProvider
    ) {}

    public updateGeminiService(newService: IGeminiService) {
        this.geminiService = newService;
    }

    public async startSession(userRequest: string, roleKey: string, presetKey: string, debugMode: boolean): Promise<void> {
        this.webviewProvider.postUserMessage(userRequest);
        this.webviewProvider.updateUIState({ isBusy: true, showContinueButton: false });

        try {
            const config = vscode.workspace.getConfiguration('aiContextAgent');
            const roles = config.get<Record<string, RoleConfig>>('roles', {});
            
            const roleConfig = roles[roleKey];
            if (!roleConfig) {
                throw new Error(`Role '${roleKey}' not found in configuration.`);
            }

            const presetConfig = roleConfig.presets[presetKey];
            if (!presetConfig) {
                throw new Error(`Preset '${presetKey}' not found for role '${roleKey}'.`);
            }
            
            const fileTreeScope = config.get<string>('fileTreeScope', 'selected');
            const fileTreeString = fileTreeScope === 'full'
                ? this.fileTreeProvider.generateFullFileTreeString()
                : this.fileTreeProvider.generateSelectedFileTreeString();
                
            const fileContents = await this.fileTreeProvider.getSelectedFilesContent();

            const promptContext: PromptContext = {
                userRequest,
                rolePromptTemplate: presetConfig.prompt,
                fileTreeString,
                fileContents,                
                history: [],
                currentDirectory: '.'
            };
            
            this.webviewProvider.postSystemMessage(`Building initial prompt for role: ${roleKey} (Preset: ${presetKey})...`);
            const initialMessages = this.promptBuilder.build(promptContext);

            this.currentSession = {
                messages: initialMessages,
                preset: presetConfig,
                debugMode,
                turn: 0,
                pendingToolCall: null,
                currentDirectory: promptContext.currentDirectory
            };

            await this.runNextStep();

        } catch (error: any) {
            this.handleError(error);
        }
    }

    public async continueSession(): Promise<void> {
        if (!this.currentSession) {
            this.webviewProvider.postErrorMessage("No active session to continue.");
            return;
        }
        this.webviewProvider.updateUIState({ isBusy: true, showContinueButton: false });

        if (this.currentSession.pendingToolCall) {
            const toolCall = this.currentSession.pendingToolCall;
            this.currentSession.pendingToolCall = null;
            await this.executeTool(toolCall);
        } else {
            await this.runNextStep();
        }
    }

    private getAvailableToolsForSession(): any {
        if (!this.currentSession || !this.currentSession.preset.tools) {
            return availableTools;
        }

        const sessionTools = this.currentSession.preset.tools;
        const filteredDeclarations = availableTools.functionDeclarations.filter(tool => 
            sessionTools.includes(tool.name)
        );

        if (filteredDeclarations.length === 0) {
            return undefined;
        }

        return { functionDeclarations: filteredDeclarations };
    }

    private async runNextStep(): Promise<void> {
        if (!this.currentSession) return;

        const MAX_TURNS = 999;                        // Пока не ограничиваем
        if (this.currentSession.turn >= MAX_TURNS) {
            this.webviewProvider.postErrorMessage('Agent reached maximum turn limit.');
            this.endSession();
            return;
        }

        this.currentSession.turn++;
        this.webviewProvider.postSystemMessage(`Agent Turn ${this.currentSession.turn}...`);

        try {
            const toolsForCall = this.getAvailableToolsForSession();

            const response = await this.geminiService.generateResponse(
                this.currentSession.preset.model,
                this.currentSession.messages,
                this.currentSession.preset.generationConfig,
                toolsForCall
            );

            const responseParts = response.parts;
            const functionCall = response.functionCall;

            if (responseParts) {
                // Добавляем все части ответа (включая мысли) в историю
                this.currentSession.messages.push({ role: 'model', parts: responseParts });

                // Отправляем части в UI для отображения
                responseParts.forEach(part => {
                    if (part.text) {
                        if (part.thought) {
                            this.webviewProvider.postThought(part.text);
                        } else {
                            this.webviewProvider.postModelMessage(part.text);
                        }
                    }
                });
            }

            if (functionCall) {
                this.webviewProvider.postSystemMessage(`Model requests to call tool: \`${functionCall.name}\`\n\`\`\`json\n${JSON.stringify(functionCall.args, null, 2)}\n\`\`\``, true);
                
                // Убедимся, что functionCall тоже добавляется в историю, если его нет в parts
                if (!responseParts?.some(p => p.functionCall)) {
                    this.currentSession.messages.push({ role: 'model', parts: [{ functionCall }] });
                }

                if (this.currentSession.debugMode) {
                    this.currentSession.pendingToolCall = functionCall;
                    this.webviewProvider.postSystemMessage("**PAUSED**: Press 'Continue' to execute the action.", true);
                    this.webviewProvider.updateUIState({ isBusy: false, showContinueButton: true });
                    return;
                }

                await this.executeTool(functionCall);

            } else if (responseParts && responseParts.some(p => p.text && !p.thought)) {
                this.webviewProvider.postSystemMessage('Task complete (model provided a final answer).');
                this.endSession();
            
            } else if (!responseParts) {
                this.webviewProvider.postErrorMessage('Model returned an empty or invalid response. Stopping.');
                this.endSession();
            }
        } catch (error: any) {
            this.handleError(error);
        }
    }

    private async executeTool(functionCall: any): Promise<void> {
        if (!this.currentSession) return;

        console.log('--- ORCHESTRATOR: Preparing to execute tool ---');
        console.log('Function Call:', JSON.stringify(functionCall, null, 2));

        const action: AgentAction = {
            type: functionCall.name,
            payload: functionCall.args
        };
        const result = await this.actionExecutor.execute(action);
        
        this.webviewProvider.postSystemMessage(`Tool result:\n\`\`\`\n${result}\n\`\`\``, true);

        this.currentSession.messages.push({
            role: 'function',
            parts: [{ functionResponse: { name: functionCall.name, response: { content: result } } }]
        });

        await this.runNextStep();
    }

    private handleError(error: any) {
        this.webviewProvider.postErrorMessage(error.message || String(error));
        this.endSession();
    }

    private endSession() {
        this.currentSession = null;
        this.webviewProvider.updateUIState({ isBusy: false, showContinueButton: false });
    }
}