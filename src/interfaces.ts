// src/interfaces.ts
import { ChatMessage, GeminiResult } from './geminiService';

/**
 * Определяет структуру действия, которое может выполнить агент.
 */
export type AgentAction = {
    type: 'read_file' | 'write_file' | 'create_file' | 'run_command';
    payload?: any;
    explanation?: string;
};

/**
 * Определяет контекст, который будет передан для сборки промпта.
 */
export interface PromptContext {
    userRequest: string;
    rolePromptTemplate: string;
    fileTreeString: string;
    fileContents: { path: string; content: string }[];
    history: ChatMessage[];    
    currentDirectory: string;
}

/**
 * Сервис для сборки финального промпта для модели.
 */
export interface IPromptBuilder {
    build(context: PromptContext): ChatMessage[];
}

/**
 * Сервис для выполнения действий, предложенных моделью.
 */
export interface IActionExecutor {
    execute(action: AgentAction): Promise<string>;
}

/**
 * Главный оркестратор, управляющий всем жизненным циклом запроса.
 */
export interface IOrchestrator {
    run(
        userRequest: string, 
        roleKey: string, 
        modelName: string, 
        debugMode: boolean
    ): Promise<void>;
}