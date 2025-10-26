// src/promptBuilderService.ts
import { ChatMessage } from './geminiService';
import { IPromptBuilder, PromptContext } from './interfaces';

export class PromptBuilderService implements IPromptBuilder {
    public build(context: PromptContext): ChatMessage[] {
        const { knowledgeBase, productTask, error } = context;

        // 1. Build the main instruction part
        let instructionText = `Based on the provided knowledge base and product data, your task is to generate a detailed product description in YAML format and call the 'save_product_card' function.

## Knowledge Base
${knowledgeBase}

## Product Data
- Category: ${productTask.category}
- SKU: ${productTask.sku}
- HTML Content:
\`\`\`html
${productTask.cutContent}
\`\`\`
`;

        // 2. Add error context if this is a retry
        if (error) {
            instructionText += `
## CORRECTION REQUIRED
Your previous attempt failed with the following validation error:
"${error}"
Analyze this error, correct the generated YAML, and call the 'save_product_card' function again with the valid data.`;
        }

        // 3. Final instruction
        instructionText += `\nYour final output must be a single call to the 'save_product_card' function with the generated YAML content.`;

        const messages: ChatMessage[] = [
            {
                role: 'user',
                parts: [{ text: instructionText }]
            }
        ];

        return messages;
    }
}