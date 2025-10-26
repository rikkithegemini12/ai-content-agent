// src/orchestrator.ts

import { IGeminiService, ChatMessage } from './geminiService';
import { DataManager } from './dataManager';
import { PromptBuilderService } from './promptBuilderService';
import { ProductTask } from './interfaces';
import { availableTools } from './tools';
import { ToolHandler } from './toolHandler';

const MAX_RETRIES = 2; // 1 initial attempt + 2 retries

export class Orchestrator {
    private successCount = 0;
    private failureCount = 0;

    constructor(
        private geminiService: IGeminiService,
        private dataManager: DataManager,
        private promptBuilder: PromptBuilderService,
        private toolHandler: ToolHandler
    ) {}

    public async run(): Promise<void> {
        console.log("AI Card Filler starting...");
        
        await this.dataManager.initialize();
        
        const todoList = this.dataManager.getTodoList();
        if (todoList.length === 0) {
            console.log("No tasks to process. Exiting.");
            return;
        }

        const knowledgeBase = this.dataManager.getKnowledgeBase();

        for (const task of todoList) {
            const success = await this.processTaskWithRetries(task, knowledgeBase);
            if (success) {
                this.successCount++;
            } else {
                this.failureCount++;
            }
        }

        this.printFinalStatistics();
        console.log("\nAI Card Filler finished.");
    }

    private async processTaskWithRetries(task: ProductTask, knowledgeBase: string): Promise<boolean> {
        console.log(`\n--- Processing SKU: ${task.sku} ---`);
        let lastError: string | undefined = undefined;
        let history: ChatMessage[] = [];

        for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
            console.log(`Attempt ${attempt + 1} of ${MAX_RETRIES + 1}...`);

            const promptMessages = this.promptBuilder.build({
                knowledgeBase,
                productTask: task,
                history,
                error: lastError,
            });

            try {
                const result = await this.geminiService.generateResponse(
                    'gemini-2.5-flash', // Or get from a config
                    promptMessages,
                    { temperature: 0.2 },
                    availableTools
                );
                
                history.push(...promptMessages);
                if(result.parts) {
                    history.push({ role: 'model', parts: result.parts });
                }

                if (result.functionCalls && result.functionCalls.length > 0) {
                    const toolCall = result.functionCalls[0];
                    if (toolCall.name === 'save_product_card') {
                        const toolResult = await this.toolHandler.handleSaveProductCard(toolCall.args, task);

                        if (toolResult.success) {
                            await this.dataManager.logSuccess(task.sku, `${this.toolHandler.outputDir}/${task.sku}.yaml`, toolResult.commentary);
                            console.log(`[SKU: ${task.sku}] Task completed successfully.`);
                            return true; // Exit the retry loop for this task
                        } else {
                            lastError = toolResult.error;
                            // On the last attempt, log the failure with commentary
                            if (attempt === MAX_RETRIES) {
                                await this.dataManager.logFailure(task.sku, lastError, toolResult.commentary);
                            }
                            console.log(`[SKU: ${task.sku}] Tool execution failed. Retrying...`);
                        }
                    }
                } else {
                     lastError = "Model did not call the 'save_product_card' function.";
                    if (attempt === MAX_RETRIES) {
                         await this.dataManager.logFailure(task.sku, lastError);
                    }
                    console.log(`[SKU: ${task.sku}] ${lastError}`);
                }

            } catch (error: any) {
                lastError = `API call failed: ${error.message}`;
                if (attempt === MAX_RETRIES) {
                    await this.dataManager.logFailure(task.sku, lastError);
                }
                console.error(`[SKU: ${task.sku}] ${lastError}`);
            }
        }
        
        console.error(`[SKU: ${task.sku}] Failed to process after ${MAX_RETRIES + 1} attempts.`);
        return false;
    }

    private printFinalStatistics(): void {
        console.log("\n--- FINAL STATISTICS ---");
        console.log(`Successfully processed: ${this.successCount}`);
        console.log(`Failed to process: ${this.failureCount}`);
        console.log("------------------------");
    }
}