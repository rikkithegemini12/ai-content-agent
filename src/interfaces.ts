// src/interfaces.ts
import { ChatMessage } from './geminiService';

/**
 * Represents a single product processing task.
 */
export interface ProductTask {
    sku: string;
    category: string;
    cutContent: string;
}

/**
 * Defines the context for building a prompt for a single product.
 */
export interface PromptContext {
    knowledgeBase: string;
    productTask: ProductTask;
    history: ChatMessage[];
    error?: string; // Optional error from a previous attempt
}

/**
 * Service for building the final prompt for the model.
 */
export interface IPromptBuilder {
    build(context: PromptContext): ChatMessage[];
}

/**
 * Generic generation config for the Gemini API.
 */
export interface GenerationConfig {
    [key: string]: any; 
}