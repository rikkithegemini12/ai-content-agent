// src/agentOrchestrator.ts
import * as vscode from 'vscode';
import { IOrchestrator, IPromptBuilder, IActionExecutor, PromptContext, AgentAction } from './interfaces';
import { IGeminiService, ChatMessage } from './geminiService';
import { FileTreeProvider } from './fileTreeProvider';
import { WebviewProvider } from './webviewProvider';
import { availableTools } from './tools';



interface AgentSession {
    messages: ChatMessage[];
    modelName: string;
    temperature: number;
    debugMode: boolean;
    turn: number;
    // Добавляем поле для хранения pending tool call, когда агент на паузе
    pendingToolCall: any | null;
    // ДОБАВЛЕНО: Отслеживаем текущую директорию в сессии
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

    public async startSession(userRequest: string, roleKey: string, modelName: string, debugMode: boolean): Promise<void> {
        this.webviewProvider.postUserMessage(userRequest);
        this.webviewProvider.updateUIState({ isBusy: true, showContinueButton: false });

        try {
            const config = vscode.workspace.getConfiguration('aiContextAgent');
            const roles = config.get<Record<string, { prompt: string; temperature: number }>>('roles', {});
            const roleConfig = roles[roleKey] || { prompt: 'You are a helpful assistant.', temperature: 0.7 };
            
            const fileTreeScope = config.get<string>('fileTreeScope', 'selected');
            const fileTreeString = fileTreeScope === 'full'
                ? this.fileTreeProvider.generateFullFileTreeString()
                : this.fileTreeProvider.generateSelectedFileTreeString();
                
            const fileContents = await this.fileTreeProvider.getSelectedFilesContent();

            // ИЗМЕНЕНО: Добавляем currentDirectory в контекст
            const promptContext: PromptContext = {
                userRequest,
                rolePromptTemplate: roleConfig.prompt,
                fileTreeString,
                fileContents,                
                history: [],
                currentDirectory: '.' // Начинаем с корневой директории проекта
            };
            
            this.webviewProvider.postSystemMessage(`Building initial prompt for role: ${roleKey}...`);
            const initialMessages = this.promptBuilder.build(promptContext);

            // ИЗМЕНЕНО: Инициализируем сессию с currentDirectory
            this.currentSession = {
                messages: initialMessages,
                modelName,
                temperature: roleConfig.temperature,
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

    // Метод для продолжения сессии (вызывается из UI)
    public async continueSession(): Promise<void> {
        if (!this.currentSession) {
            this.webviewProvider.postErrorMessage("No active session to continue.");
            return;
        }
        this.webviewProvider.updateUIState({ isBusy: true, showContinueButton: false });

        // Если есть ожидающий вызов инструмента, выполняем его
        if (this.currentSession.pendingToolCall) {
            const toolCall = this.currentSession.pendingToolCall;
            this.currentSession.pendingToolCall = null;
            await this.executeTool(toolCall);
        } else {
            // Иначе, просто запускаем следующий шаг цикла
            await this.runNextStep();
        }
    }

    // Выполняет один шаг цикла ReAct
    private async runNextStep(): Promise<void> {
        if (!this.currentSession) return;

        const MAX_TURNS = 15;
        if (this.currentSession.turn >= MAX_TURNS) {
            this.webviewProvider.postErrorMessage('Agent reached maximum turn limit.');
            this.endSession();
            return;
        }

        this.currentSession.turn++;
        this.webviewProvider.postSystemMessage(`Agent Turn ${this.currentSession.turn}...`);

        try {
            const response = await this.geminiService.generateResponse(
                this.currentSession.modelName,
                this.currentSession.messages,
                this.currentSession.temperature,
                availableTools
            );

            const textResponse = response.text;
            const functionCall = response.functionCall;
            

            // 1. Сначала отображаем ЛЮБОЙ текст, который вернула модель.
            // Это могут быть ее "мысли" или объяснение перед вызовом инструмента.
            if (textResponse) {
                this.webviewProvider.postModelMessage(textResponse);
            }

            // 2. Затем, если есть вызов инструмента, обрабатываем его.
            if (functionCall) {
                this.webviewProvider.postSystemMessage(`Model requests to call tool: \`${functionCall.name}\`\n\`\`\`json\n${JSON.stringify(functionCall.args, null, 2)}\n\`\`\``, true);
                
                this.currentSession.messages.push({ role: 'model', parts: [{ functionCall }] });

                if (this.currentSession.debugMode) {
                    this.currentSession.pendingToolCall = functionCall;
                    this.webviewProvider.postSystemMessage("**PAUSED**: Press 'Continue' to execute the action.", true);
                    this.webviewProvider.updateUIState({ isBusy: false, showContinueButton: true });
                    return; // Выходим, ждем команды 'continue'
                }

                await this.executeTool(functionCall);

            } else if (textResponse) {
                // 3. Если вызова инструмента НЕ БЫЛО, но текст был, значит это финальный ответ.
                this.webviewProvider.postSystemMessage('Task complete (model provided a final answer).');
                this.endSession();
            
            } else {
                // 4. Если не было ни текста, ни вызова инструмента - это ошибка.
                this.webviewProvider.postErrorMessage('Model returned an empty or invalid response. Stopping.');
                this.endSession();
            }
        } catch (error: any) {
            this.handleError(error);
        }
    }

    // Выполнение инструмента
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

        // Добавляем результат выполнения инструмента в историю
        this.currentSession.messages.push({
            role: 'function',
            parts: [{ functionResponse: { name: functionCall.name, response: { content: result } } }]
        });

        // После выполнения инструмента, автоматически запускаем следующий шаг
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