// src/dataManager.ts
import * as fs from 'fs/promises';
import * as path from 'path';
import Papa from 'papaparse';
import { ProductTask } from './interfaces';
import { Buffer } from 'buffer';
import iconv from 'iconv-lite';

// Helper to read the malformed cuts.csv file
async function readCutsCsv(filePath: string): Promise<any[]> {
    try {
        const buffer = await fs.readFile(filePath);
        const fileContent = iconv.decode(buffer, 'cp1251');
        
        const lines = fileContent.trim().split(/\r?\n/);
        const header = lines[0].split(';');
        
        // Find the indices of the columns we need
        const skuIndex = header.indexOf('SKU');
        const classIndex = header.indexOf('Class');
        const cutIndex = header.indexOf('Cut');
        const cut2Index = header.indexOf('Cut2');

        if (skuIndex === -1 || classIndex === -1 || cutIndex === -1) {
            throw new Error('Cuts.csv is missing required columns: SKU, Class, or Cut.');
        }

        const data = lines.slice(1).map(line => {
            const values = line.split(';');
            const row: { [key: string]: string | undefined } = {};
            
            // This is a hack to deal with the messy CSV format
            row['SKU'] = values[skuIndex];
            row['Class'] = values[classIndex] ? values[classIndex].replace(/\"/g, '') : ''; // Get rid of quotes
            row['Cut'] = values[cutIndex];
            row['Cut2'] = cut2Index !== -1 ? values[cut2Index] : undefined;

            return row;
        }).filter(row => row['SKU']); // Filter out empty lines

        return data;

    } catch (error: any) {
        if (error.code === 'ENOENT') {
            return []; // File not found is okay
        }
        throw error;
    }
}


// Helper for regular CSV files
async function readCsvFile(filePath: string): Promise<any[]> {
    try {
        const fileContent = await fs.readFile(filePath, 'utf-8');
        
        // Try parsing with semicolon first, then fallback to comma
        let result = Papa.parse(fileContent, {
            header: true,
            skipEmptyLines: true,
            delimiter: ';',
        });

        // If semicolon parsing is weak (e.g., one big column), try comma
        if (result.errors.length > 0 || (result.data.length > 0 && result.data[0] && typeof result.data[0] === 'object' && Object.keys(result.data[0]).length < 2)) {
             console.log("Semicolon parsing failed or was weak, trying comma.");
             result = Papa.parse(fileContent, {
                header: true,
                skipEmptyLines: true,
                delimiter: ',',
            });
        }
        
        if (result.errors.length > 0) {
            // Log errors but don't throw, as we might still have partial data
            console.warn(`CSV parsing errors in ${filePath}:`, result.errors);
        }
        
        return result.data;

    } catch (error: any) {
        if (error.code === 'ENOENT') {
            return []; // File not found is okay, just return empty array
        }
        throw error; // Other errors should be thrown
    }
}

export class DataManager {
    private knowledgeBase: string = '';
    private todoList: ProductTask[] = [];

    constructor(
        private rulesPath: string = './rules',
        private cutsCsvPath: string = './cuts.csv',
        private outputCsvPath: string = './output.csv'
    ) {}

    public async initialize(): Promise<void> {
        await this.loadKnowledgeBase();
        await this.buildTodoList();
    }

    public getKnowledgeBase(): string {
        return this.knowledgeBase;
    }

    public getTodoList(): ProductTask[] {
        return this.todoList;
    }

    private async loadKnowledgeBase(): Promise<void> {
        try {
            const getAllFiles = async (dirPath: string): Promise<string[]> => {
                let fileList: string[] = [];
                const files = await fs.readdir(dirPath, { withFileTypes: true });
                for (const file of files) {
                    const fullPath = path.join(dirPath, file.name);
                    if (file.isDirectory()) {
                        fileList = fileList.concat(await getAllFiles(fullPath));
                    } else {
                        fileList.push(fullPath);
                    }
                }
                return fileList;
            };
            const allFiles = await getAllFiles(this.rulesPath);

            let combinedContent = '';
            for (const filePath of allFiles) {
                const content = await fs.readFile(filePath, 'utf-8');
                combinedContent += `--- START OF ${path.basename(filePath)} ---\n${content}\n--- END OF ${path.basename(filePath)} ---\n\n`;
            }
            this.knowledgeBase = combinedContent;
            console.log(`Knowledge base loaded from ${allFiles.length} file(s).`);
        } catch (error) {
            console.error(`Error loading knowledge base from ${this.rulesPath}:`, error);
            this.knowledgeBase = ''; // Ensure it's empty on error
        }
    }

    private async buildTodoList(): Promise<void> {
        console.log('Building TODO list...');
        try {
            const outputData = await readCsvFile(this.outputCsvPath);
            const successSkus = new Set(
                outputData.filter(row => row.status === 'success').map(row => row.SKU)
            );

            // Use the new robust CSV reader for cuts.csv
            const cutsData = await readCutsCsv(this.cutsCsvPath);
            
            if (cutsData.length === 0) {
                console.warn(`Warning: ${this.cutsCsvPath} is empty or not found. No tasks to process.`);
                this.todoList = [];
                return;
            }

            const tasks: ProductTask[] = [];
            for (const row of cutsData) {
                if (row.SKU && !successSkus.has(row.SKU)) {
                    let combinedCutContent = '';
                    try {
                        const cutPath = row.Cut;
                        if (cutPath && typeof cutPath === 'string' && cutPath.trim() !== '') {
                             combinedCutContent += await fs.readFile(cutPath.trim(), 'utf-8');
                        }

                        const cut2Path = row.Cut2;
                        if (cut2Path && typeof cut2Path === 'string' && cut2Path.trim() !== '') {
                            combinedCutContent += `\n\n--- Additional Content ---\n\n` + await fs.readFile(cut2Path.trim(), 'utf-8');
                        }

                        if (combinedCutContent) {
                            tasks.push({
                                sku: row.SKU,
                                category: row.Class || 'Unknown', // Use a fallback
                                cutContent: combinedCutContent,
                            });
                        } else {
                            console.warn(`Skipping SKU ${row.SKU} as no content could be read from Cut or Cut2.`);
                        }
                    } catch (fileError) {
                        console.error(`Error processing files for SKU ${row.SKU}:`, fileError);
                    }
                }
            }
            
            this.todoList = tasks;
            console.log(`Todo list built. ${tasks.length} tasks to process.`);

        } catch (error) {
            console.error('Failed to build todo list:', error);
            this.todoList = [];
        }
    }

    public async logSuccess(sku: string, yamlPath: string, commentary?: string): Promise<void> {
        const record = {
            SKU: sku,
            status: 'success',
            yaml_path: yamlPath,
            error: '',
            commentary: commentary || ''
        };
        await this.updateOutput(record);
    }

    public async logFailure(sku: string, lastError: string, commentary?: string): Promise<void> {
        const record = {
            SKU: sku,
            status: 'failure',
            yaml_path: '',
            error: lastError,
            commentary: commentary || ''
        };
        await this.updateOutput(record);
    }

    private async updateOutput(record: { SKU: string;[key: string]: any }): Promise<void> {
        let outputData = await readCsvFile(this.outputCsvPath);
        
        // Ensure all records are plain objects, not PapaParse rows
        outputData = outputData.map(row => ({...row}));

        const recordIndex = outputData.findIndex(row => row.SKU === record.SKU);

        if (recordIndex !== -1) {
            // Update existing record
            outputData[recordIndex] = { ...outputData[recordIndex], ...record };
        } else {
            // Add new record
            outputData.push(record);
        }

        // Define the header to ensure column order
        const header = ['SKU', 'status', 'yaml_path', 'error', 'commentary'];

        // Write the entire file back, standardizing on semicolon and letting PapaParse handle quotes
        const csvContent = Papa.unparse(outputData, {
            delimiter: ';',
            header: true,
            columns: header, // Enforce column order
        });

        await fs.writeFile(this.outputCsvPath, csvContent, 'utf-8');
    }
}