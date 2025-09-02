// src/agentOrchestrator.ts
import * as vscode from 'vscode';
import { IPromptBuilder, IActionExecutor, PromptContext, AgentAction, RoleConfig, PresetConfig, ChatSession } from './interfaces';
import { IGeminiService, ChatMessage } from './geminiService';
import { FileTreeProvider } from './fileTreeProvider';
import { WebviewProvider } from './webviewProvider';
import { availableTools } from './tools';
import { ChatSessionManager } from './chatSessionManager';

export class AgentOrchestrator {
    private turnCounter = 0; // Счетчик ходов для предотвращения бесконечных циклов в рамках одного запроса

    constructor(
        private promptBuilder: IPromptBuilder,
        private geminiService: IGeminiService,
        private fileTreeProvider: FileTreeProvider,
        private actionExecutor: IActionExecutor,
        private webviewProvider: WebviewProvider,
        private sessionManager: ChatSessionManager // Новый менеджер сессий
    ) {}

    public updateGeminiService(newService: IGeminiService) {
        this.geminiService = newService;
    }

    /**
     * Обрабатывает новый запрос пользователя. Может создать новую сессию или продолжить существующую.
     */
    public async processUserRequest(
        userRequest: string,
        roleKey: string,
        presetKey: string,
        debugMode: boolean,
        sessionId: string | null
    ): Promise<void> {
        this.webviewProvider.postUserMessage(userRequest);
        this.webviewProvider.updateUIState({ isBusy: true, showContinueButton: false });
        this.turnCounter = 0; // Сбрасываем счетчик при новом запросе

        try {
            let session: ChatSession;
            let isFirstTurn: boolean;

            const userMessage: ChatMessage = {
                role: 'user',
                parts: [{ text: userRequest }]
            };

            if (!sessionId) {
                // Создаем новую сессию, если ID не предоставлен
                this.webviewProvider.postSystemMessage(`Creating new chat session...`);
                session = await this.sessionManager.createSession(userMessage);
                
                // Сохраняем метаданные в сессии
                session.roleKey = roleKey;
                session.presetKey = presetKey;
                session.debugMode = debugMode;
                isFirstTurn = true;
                
            } else {
                // Загружаем существующую сессию и добавляем новое сообщение
                const existingSession = await this.sessionManager.getSession(sessionId);
                if (!existingSession) {
                    throw new Error(`Session with ID '${sessionId}' not found.`);
                }
                session = existingSession;
                session.messages.push(userMessage);
                isFirstTurn = false;
            }
            
            // Важно: передаем ID сессии в UI, чтобы он знал, с каким чатом мы работаем
            this.webviewProvider.setActiveChat(session);

            await this.runNextStep(session.id, isFirstTurn);

        } catch (error: any) {
            this.handleError(error);
        }
    }

    /**
     * Вызывается, когда пользователь нажимает "Continue" в режиме отладки.
     */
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

        const lastModelMessage = session.messages[session.messages.length - 1];
        const pendingToolCall = lastModelMessage?.parts.find(p => p.functionCall)?.functionCall;

        if (pendingToolCall) {
            await this.executeTool(pendingToolCall, session.id);
        } else {
            // Если не было ожидающего вызова, просто продолжаем как обычно
            await this.runNextStep(session.id);
        }
    }

    private getAvailableToolsForSession(preset: PresetConfig): any {
        if (!preset.tools) {
            return availableTools; // Возвращаем все инструменты, если не указано иное
        }

        const sessionTools = preset.tools;
        const filteredDeclarations = availableTools.functionDeclarations.filter(tool =>
            sessionTools.includes(tool.name)
        );

        if (filteredDeclarations.length === 0) {
            return undefined; // Явно указываем, что инструменты не используются
        }

        return { functionDeclarations: filteredDeclarations };
    }

    private async runNextStep(sessionId: string, isFirstTurn: boolean = false): Promise<void> {
        const session = await this.sessionManager.getSession(sessionId);
        if (!session) {
            this.handleError(new Error(`Session ${sessionId} not found during runNextStep.`));
            return;
        }

        const MAX_TURNS = 50; // Ограничение на количество шагов в рамках ОДНОГО запроса
        if (this.turnCounter >= MAX_TURNS) {
            this.webviewProvider.postErrorMessage('Agent reached maximum turn limit for this request.');
            this.finishRequest();
            return;
        }

        this.turnCounter++;
        this.webviewProvider.postSystemMessage(`Agent Turn ${this.turnCounter}...`);

        try {
            // Получаем конфиг из сессии
            const config = vscode.workspace.getConfiguration('aiContextAgent');
            const roles = config.get<Record<string, RoleConfig>>('roles', {});
            const roleConfig = roles[session.roleKey!];
            const presetConfig = roleConfig?.presets[session.presetKey!];

            if (!presetConfig) {
                throw new Error(`Preset '${session.presetKey}' for role '${session.roleKey}' not found.`);
            }
            
            let messagesToProcess: ChatMessage[];

            if (isFirstTurn) {
                 // Собираем полный ко��текст для первого хода
                const fileTreeString = this.fileTreeProvider.generateSelectedFileTreeString();
                const fileContents = await this.fileTreeProvider.getSelectedFilesContent();
                const lastUserMessage = session.messages[session.messages.length - 1];
                
                const promptContext: PromptContext = {
                    userRequest: lastUserMessage.parts[0].text,
                    rolePromptTemplate: presetConfig.prompt,
                    fileTreeString,
                    fileContents,
                    history: session.messages.slice(0, -1), // Вся история, кроме последнего сообщения
                    currentDirectory: '.'
                };
                messagesToProcess = this.promptBuilder.build(promptContext);
                // Заменяем временное сообщение на полный промпт
                session.messages.pop();
                session.messages.push(...messagesToProcess);
            } else {
                // Для последующих ходов просто используем текущую историю
                messagesToProcess = session.messages;
            }

            const toolsForCall = this.getAvailableToolsForSession(presetConfig);

            const response = await this.geminiService.generateResponse(
                presetConfig.model,
                messagesToProcess,
                presetConfig.generationConfig,
                toolsForCall
            );

            const responseParts = response.parts;
            const functionCall = response.functionCall;
            
            // Добавляем ответ модели в историю
            if (responseParts) {
                session.messages.push({ role: 'model', parts: responseParts });
            }

            // Отображаем ответ в UI
            responseParts?.forEach(part => {
                if (part.text) {
                    if (part.thought) {
                        this.webviewProvider.postThought(part.text);
                    } else {
                        this.webviewProvider.postModelMessage(part.text);
                    }
                }
            });

            if (functionCall) {
                this.webviewProvider.postSystemMessage(`Model requests to call tool: \`${functionCall.name}\`\n\`\`\`json\n${JSON.stringify(functionCall.args, null, 2)}\n\`\`\``, true);

                if (session.debugMode) {
                    this.webviewProvider.postSystemMessage("**PAUSED**: Press 'Continue' to execute the action.", true);
                    this.webviewProvider.updateUIState({ isBusy: false, showContinueButton: true });
                    await this.sessionManager.updateSession(session);
                    return; // Выходим, ждем команды пользователя
                }

                await this.executeTool(functionCall, session.id);

            } else if (responseParts?.some(p => p.text && !p.thought)) {
                this.webviewProvider.postSystemMessage('Task complete (model provided a final answer).');
                await this.sessionManager.updateSession(session); // Сохраняем финальный ответ
                this.finishRequest();
            } else {
                 this.webviewProvider.postErrorMessage('Model returned an empty or invalid response. Stopping.');
                 await this.sessionManager.updateSession(session);
                 this.finishRequest();
            }
        } catch (error: any) {
            // Instead of looping, report the error and PAUSE to allow for user intervention.
            this.webviewProvider.postErrorMessage(`An error occurred during model generation: ${error.message}`);
            
            if (!session) {
                this.handleError(new Error(`Critical: Session not found while handling a generation error.`));
                return;
            }

            // Add a "function response" with the error details to the history
            session.messages.push({
                role: 'function',
                parts: [{
                    functionResponse: {
                        name: 'error_handler', // A generic name for generation/syntax errors
                        response: {
                            error: `The previous attempt to generate a response or function call failed. You must analyze the error and correct your approach. Error details: ${error.message}`
                        }
                    }
                }]
            });

            // ALWAYS pause on error to prevent infinite loops and allow for debugging.
            this.webviewProvider.postSystemMessage("**PAUSED ON ERROR**: Press 'Continue' to let the agent retry.", true);
            this.webviewProvider.updateUIState({ isBusy: false, showContinueButton: true });
            await this.sessionManager.updateSession(session);
            return; // Exit the loop and wait for the user to press "Continue"
        }
    }

    private async executeTool(functionCall: any, sessionId: string): Promise<void> {
        const session = await this.sessionManager.getSession(sessionId);
        if (!session) {
             this.handleError(new Error(`Session ${sessionId} not found during tool execution.`));
            return;
        }

        const action: AgentAction = {
            type: functionCall.name,
            payload: functionCall.args
        };
        const result = await this.actionExecutor.execute(action);

        this.webviewProvider.postSystemMessage(`Tool result:\n\`\`\`\n${result}\n\`\`\``, true);

        // Добавляем результат вызова функции в историю
        session.messages.push({
            role: 'function',
            parts: [{ functionResponse: { name: functionCall.name, response: { content: result } } }]
        });
        
        await this.sessionManager.updateSession(session);

        // Продолжаем выполнение
        await this.runNextStep(sessionId);
    }

    private handleError(error: any) {
        this.webviewProvider.postErrorMessage(error.message || String(error));
        this.finishRequest();
    }

    private finishRequest() {
        this.turnCounter = 0; // Сбрасываем счетчик для следующего запроса
        this.webviewProvider.updateUIState({ isBusy: false, showContinueButton: false });
    }
}