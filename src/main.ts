// src/main.ts
import dotenv from 'dotenv';
import { Orchestrator } from './orchestrator';
import { GeminiService, IGeminiService } from './geminiService';
import { GeminiCliService } from './geminiCliService';
import { DataManager } from './dataManager';
import { PromptBuilderService } from './promptBuilderService';
import { ToolHandler } from './toolHandler';

// Load environment variables from .env file
dotenv.config();

function getGeminiService(): IGeminiService {
    const authMode = process.env.GEMINI_AUTH_MODE || 'cli'; // Default to 'cli'

    if (authMode === 'cli') {
        console.log("Using Gemini CLI for authentication.");
        return new GeminiCliService();
    } else if (authMode === 'api') {
        console.log("Using Gemini API Key for authentication.");
        return new GeminiService();
    } else {
        console.error(`Invalid GEMINI_AUTH_MODE: "${authMode}". Defaulting to CLI.`);
        return new GeminiCliService();
    }
}

async function main() {
    const geminiService = getGeminiService(); 
    
    // Initialize all services
    const dataManager = new DataManager();
    const promptBuilder = new PromptBuilderService();
    const toolHandler = new ToolHandler();
    const orchestrator = new Orchestrator(geminiService, dataManager, promptBuilder, toolHandler);

    try {
        await orchestrator.run();
    } catch (error) {
        console.error("A critical error occurred:", error);
        process.exit(1);
    }
}

main();