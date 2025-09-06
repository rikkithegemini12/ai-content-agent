// src/agentOrchestrator.ts
import * as vscode from 'vscode';
import { IPromptBuilder, IActionExecutor, PromptContext, AgentAction, RoleConfig, PresetConfig, ChatSession } from './interfaces';
import { IGeminiService, ChatMessage, GeminiResult } from './geminiService';
import { FileTreeProvider } from './fileTreeProvider';
import { WebviewProvider } from './webviewProvider';
import { availableTools } from './tools';
import { ChatSessionManager } from './chatSessionManager';

export class AgentOrchestrator {
    private turnCounter = 0;

    constructor(
        private promptBuilder: IPromptBuilder,
        private geminiService: IGeminiService,
        private fileTreeProvider: FileTreeProvider,
        private actionExecutor: IActionExecutor,
        private webviewProvider: WebviewProvider,
        private sessionManager: ChatSessionManager
    ) {}

    public updateGeminiService(newService: IGeminiService) {
        this.geminiService = newService;
    }

    public async processUserRequest(
        userRequest: string,
        roleKey: string,
        presetKey: string,
        debugMode: boolean,
        sessionId: string | null
    ): Promise<void> {
        this.webviewProvider.postUserMessage(userRequest);
        this.webviewProvider.updateUIState({ isBusy: true, showContinueButton: false });
        this.turnCounter = 0;

        try {
            let session: ChatSession;
            let isFirstTurn: boolean;

            const userMessage: ChatMessage = { role: 'user', parts: [{ text: userRequest }] };

            if (!sessionId) {
                this.webviewProvider.postSystemMessage(`Creating new chat session...`);
                session = await this.sessionManager.createSession(userMessage);
                session.roleKey = roleKey;
                session.presetKey = presetKey;
                session.debugMode = debugMode;
                isFirstTurn = true;
            } else {
                const existingSession = await this.sessionManager.getSession(sessionId);
                if (!existingSession) throw new Error(`Session with ID '${sessionId}' not found.`);
                session = existingSession;
                session.messages.push(userMessage);
                isFirstTurn = false;
            }
            
            this.webviewProvider.setActiveChat(session);
            await this.runNextStep(session.id, isFirstTurn);

        } catch (error: any) {
            this.handleError(error);
        }
    }

    public async continueSession(sessionId: string): Promise<void> {
        if (!sessionId) {
            this.webviewProvider.postErrorMessage("No active session ID provided to continue.");
            return;
        }

        const session = await this.sessionManager.getSession(sessionId);
        if (!session) {
            this.webviewProvider.postErrorMessage(`No active session found for ID ${sessionId} to continue.`);
            return;
        }

        this.webviewProvider.updateUIState({ isBusy: true, showContinueButton: false });

        const lastMessage = session.messages[session.messages.length - 1];
        const functionCalls = lastMessage?.role === 'model' && lastMessage.parts?.filter(p => p.functionCall).map(p => p.functionCall);

        if (functionCalls && functionCalls.length > 0) {
            this.webviewProvider.postSystemMessage(`Continuing by executing ${functionCalls.length} tool(s)...`, true);
            await this.executeTools(functionCalls, session.id);
        } else {
            this.webviewProvider.postSystemMessage('Continuing processing...', true);
            await this.runNextStep(session.id);
        }
    }

    private getAvailableToolsForSession(preset: PresetConfig): any {
        if (!preset.tools) return availableTools;
        const filteredDeclarations = availableTools.functionDeclarations.filter(tool => preset.tools!.includes(tool.name));
        if (filteredDeclarations.length === 0) return undefined;
        return { functionDeclarations: filteredDeclarations };
    }

    private async runNextStep(sessionId: string, isFirstTurn: boolean = false): Promise<void> {
        const session = await this.sessionManager.getSession(sessionId);
        if (!session) {
            this.handleError(new Error(`Session ${sessionId} not found during runNextStep.`));
            return;
        }

        const MAX_TURNS = 50;
        if (this.turnCounter++ >= MAX_TURNS) {
            this.webviewProvider.postErrorMessage('Agent reached maximum turn limit.');
            this.finishRequest();
            return;
        }

        this.webviewProvider.postSystemMessage(`Agent Turn ${this.turnCounter}...`);

        try {
            const config = vscode.workspace.getConfiguration('aiContextAgent');
            const roles = config.get<Record<string, RoleConfig>>('roles', {});
            const roleConfig = roles[session.roleKey!];
            const presetConfig = roleConfig?.presets[session.presetKey!];

            if (!presetConfig) throw new Error(`Preset '${session.presetKey}' not found.`);

            let messagesToProcess: ChatMessage[];
            if (isFirstTurn) {
                const lastUserMessage = session.messages[session.messages.length - 1];
                const promptContext: PromptContext = {
                    userRequest: lastUserMessage.parts[0].text,
                    rolePromptTemplate: presetConfig.prompt,
                    fileTreeString: this.fileTreeProvider.generateSelectedFileTreeString(),
                    fileContents: await this.fileTreeProvider.getSelectedFilesContent(),
                    history: session.messages.slice(0, -1),
                    currentDirectory: '.'
                };
                messagesToProcess = this.promptBuilder.build(promptContext);
                session.messages.pop();
                session.messages.push(...messagesToProcess);
            } else {
                messagesToProcess = session.messages;
            }

            const toolsForCall = this.getAvailableToolsForSession(presetConfig);
            const response = await this.geminiService.generateResponse(
                presetConfig.model,
                messagesToProcess,
                presetConfig.generationConfig,
                toolsForCall
            );
            
            this.processModelResponse(session, response);

        } catch (error: any) {
            this.handleError(error, session);
        }
    }

    private async processModelResponse(session: ChatSession, response: GeminiResult) {
        session.messages.push({ role: 'model', parts: response.parts! });

        response.parts?.forEach(part => {
            if (part.text) {
                if (part.thought) this.webviewProvider.postThought(part.text);
                else this.webviewProvider.postModelMessage(part.text);
            }
        });

        if (response.functionCalls && response.functionCalls.length > 0) {
            this.webviewProvider.postSystemMessage(`Model requests to call ${response.functionCalls.length} tool(s).`, true);
            response.functionCalls.forEach(call => {
                this.webviewProvider.postSystemMessage(`- \`${call.name}\`\n\`\`\`json\n${JSON.stringify(call.args, null, 2)}\n\`\`\``, true);
            });
            
            if (session.debugMode) {
                this.pauseForUser("**PAUSED**: Press 'Continue' to execute the actions.");
            } else {
                await this.executeTools(response.functionCalls, session.id);
            }
        } else {
            this.webviewProvider.postSystemMessage('Task complete (model provided a final answer).');
            this.finishRequest();
        }
        await this.sessionManager.updateSession(session);
    }
    
    private async executeTools(functionCalls: any[], sessionId: string): Promise<void> {
        const session = await this.sessionManager.getSession(sessionId);
        if (!session) throw new Error(`Session ${sessionId} not found.`);

        const functionResponseParts: any[] = [];
        for (const functionCall of functionCalls) {
            const result = await this.actionExecutor.execute({ type: functionCall.name, payload: functionCall.args });
            this.webviewProvider.postSystemMessage(`Tool \`${functionCall.name}\` result:\n\`\`\`\n${result}\n\`\`\``, true);
            functionResponseParts.push({ functionResponse: { name: functionCall.name, response: { content: result } } });
        }

        session.messages.push({ role: 'function', parts: functionResponseParts });
        await this.sessionManager.updateSession(session);
        await this.runNextStep(sessionId);
    }

    private pauseForUser(message: string) {
        this.webviewProvider.postSystemMessage(message, true);
        this.webviewProvider.updateUIState({ isBusy: false, showContinueButton: true });
    }

    private handleError(error: any, session?: ChatSession) {
        const errorMessage = `An unexpected error occurred: ${error.message}`;
        this.webviewProvider.postErrorMessage(errorMessage);

        if (session && error.message.includes('MALFORMED_FUNCTION_CALL')) {
            const malformedCallMatch = error.message.match(/Details: ([\s\S]*)/);
            const malformedCallText = malformedCallMatch ? malformedCallMatch[1] : 'The model tried to call a tool with an invalid format.';

            this.webviewProvider.postSystemMessage(`Модель попыталась вызвать инструмент, но вызов был некорректным:\n\`\`\`\n${malformedCallText}\n\`\`\``, true);
            
            // The KEY FIX: Add a "fake" model->function turn to the history to allow the model to self-correct.
            session.messages.push(
                { role: 'model', parts: [{ functionCall: { name: 'malformed_tool_call', args: { error: malformedCallText } } }] },
                { role: 'function', parts: [{ functionResponse: { name: 'malformed_tool_call', response: { content: `Error: Invalid tool call format. ${malformedCallText}. I must correct the function call format in my next turn.` } } }] }
            );
            
            this.pauseForUser("**PAUSED ON UNEXPECTED ERROR**");
            this.sessionManager.updateSession(session);
        } else {
            this.finishRequest();
        }
    }

    private finishRequest() {
        this.turnCounter = 0;
        this.webviewProvider.updateUIState({ isBusy: false, showContinueButton: false });
    }
}