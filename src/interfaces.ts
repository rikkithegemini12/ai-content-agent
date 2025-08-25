// src/interfaces.ts
import { ChatMessage } from './geminiService';

/**
 * Определяет структуру действия, которое может выполнить агент.
 */
export type AgentAction = {
    type: 'read_file' | 'write_file' | 'create_file' | 'run_command' | 'insert_content' | 'search_and_replace';
    payload?: any;
    explanation?: string;
};

/**
 * Конфигурация генерации для API. Позволяет добавлять любые параметры.
 */
export interface GenerationConfig {
    [key: string]: any; 
}

/**
 * Конфигурация для одного пресета настроек модели.
 */
export interface PresetConfig {
    prompt: string;
    model: string;
    tools?: string[];
    generationConfig?: GenerationConfig;
}

/**
 * Конфигурация для одной роли, содержащей несколько пресетов.
 */
export interface RoleConfig {
    description: string;
    presets: Record<string, PresetConfig>;
}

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
    startSession(
        userRequest: string, 
        roleKey: string, 
        presetKey: string, 
        debugMode: boolean
    ): Promise<void>;
    continueSession(): Promise<void>;
}