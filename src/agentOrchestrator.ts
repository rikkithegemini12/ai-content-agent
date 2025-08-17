// src/agentOrchestrator.ts
import * as vscode from 'vscode';
import { IOrchestrator, IPromptBuilder, IActionExecutor, PromptContext, AgentAction } from './interfaces';
import { IGeminiService } from './geminiService';
import { FileTreeProvider } from './fileTreeProvider';
import { WebviewProvider } from './webviewProvider';

export class AgentOrchestrator implements IOrchestrator {
    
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

    public async run(userRequest: string, roleKey: string, modelName: string, debugMode: boolean): Promise<void> {
        this.webviewProvider.postUserMessage(userRequest);
        this.webviewProvider.updateUIState({ isBusy: true });

        try {
            const config = vscode.workspace.getConfiguration('aiContextAgent');
            const roles = config.get<Record<string, { prompt: string; temperature: number }>>('roles', {});
            const roleConfig = roles[roleKey] || { prompt: 'You are a helpful assistant.', temperature: 0.7 };
            
            const fileTreeScope = config.get<string>('fileTreeScope', 'selected');
            const fileTreeString = fileTreeScope === 'full'
                ? this.fileTreeProvider.generateFullFileTreeString()
                : this.fileTreeProvider.generateSelectedFileTreeString();
                
            const fileContents = await this.fileTreeProvider.getSelectedFilesContent();

            const promptContext: PromptContext = {
                userRequest,
                rolePromptTemplate: roleConfig.prompt,
                fileTreeString,
                fileContents,
                history: []
            };
            
            this.webviewProvider.postSystemMessage(`Building prompt for role: ${roleKey}...`);
            const messages = this.promptBuilder.build(promptContext);

            if (debugMode) {
                this.webviewProvider.postSystemMessage(`**Debug: Sending payload to ${modelName}**\n\`\`\`json\n${JSON.stringify(messages, null, 2)}\n\`\`\``, true);
            }
            
            this.webviewProvider.postSystemMessage(`Sending request to ${modelName}...`);

            const response = await this.geminiService.generateResponse(
                modelName,
                messages,
                roleConfig.temperature
            );

            this.webviewProvider.postModelMessage(`\`\`\`json\n${response.text}\n\`\`\``);

            const actions = this.parseActionsFromModel(response.text);
            if (actions.length > 0) {
                this.webviewProvider.postSystemMessage(`Model proposed ${actions.length} action(s). Executing now...`);
                for (const action of actions) {
                    this.webviewProvider.postSystemMessage(`Executing: \`${action.type}\`...\n\`\`\`json\n${JSON.stringify(action.payload || {}, null, 2)}\n\`\`\``, true);
                    const result = await this.actionExecutor.execute(action);
                    this.webviewProvider.postSystemMessage(`Result:\n\`\`\`\n${result}\n\`\`\``, true);

                    // Если действие было "noop", останавливаем выполнение
                    if (action.type === 'noop') {
                        this.webviewProvider.postSystemMessage('Task complete (noop action received).');
                        break; 
                    }
                }
            } else {
                this.webviewProvider.postSystemMessage('Model did not propose any actions. Task considered complete.');
            }
            
        } catch (error: any) {
            this.webviewProvider.postErrorMessage(error.message || String(error));
        } finally {
            this.webviewProvider.updateUIState({ isBusy: false });
        }
    }

    private parseActionsFromModel(text: string): AgentAction[] {
        try {
            // Ищем JSON внутри блока ```json ... ```
            const fencedRegex = /```(?:json)?\n([\s\S]*?)\n```/g;
            const match = fencedRegex.exec(text);
            const parsableText = match ? match[1] : text;

            const parsed = JSON.parse(parsableText);
            if (Array.isArray(parsed.actions)) {
                return parsed.actions.filter((a: any) => a && typeof a.type === 'string');
            }
            this.webviewProvider.postErrorMessage(`Parsed JSON does not contain an 'actions' array. Response: ${text}`);
            return [];
        } catch (err) {
            this.webviewProvider.postErrorMessage(`Failed to parse model's JSON response: ${(err as Error).message}\nRaw response:\n${text}`);
            return [];
        }
    }
}