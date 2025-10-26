// src/toolHandler.ts
import * as fs from 'fs/promises';
import * as path from 'path';
import yaml from 'js-yaml';
import { ProductTask } from './interfaces';

export type ToolResult = {
    success: true;
    commentary?: string;
} | {
    success: false;
    error: string;
    commentary?: string;
};

export class ToolHandler {

    constructor(
        public outputDir: string = './output',
        private logFilePath: string = './main.log'
    ) {}

    public async handleSaveProductCard(
        args: { yaml_content: string; commentary?: string },
        task: ProductTask
    ): Promise<ToolResult> {
        
        // 1. Log commentary if it exists
        if (args.commentary) {
            const logMessage = `[${new Date().toISOString()}] [SKU: ${task.sku}] LLM Commentary: ${args.commentary}\n`;
            await fs.appendFile(this.logFilePath, logMessage);
        }

        // 2. Validate YAML
        try {
            yaml.load(args.yaml_content);
        } catch (e: any) {
            console.error(`[SKU: ${task.sku}] YAML validation failed:`, e.message);
            return { success: false, error: `YAML Parsing Error: ${e.message}`, commentary: args.commentary };
        }

        // 3. Save the file
        try {
            const fileName = `${task.sku}.yaml`;
            const filePath = path.join(this.outputDir, fileName);
            await fs.mkdir(path.dirname(filePath), { recursive: true });
            await fs.writeFile(filePath, args.yaml_content, 'utf-8');
            console.log(`[SKU: ${task.sku}] Successfully saved YAML to ${filePath}`);
            
            return { success: true, commentary: args.commentary };
        } catch (e: any) {
            const errorMessage = `Failed to save YAML file for SKU ${task.sku}: ${e.message}`;
            console.error(errorMessage);
            return { success: false, error: errorMessage, commentary: args.commentary };
        }
    }
}