// src/diagnosticService.ts
import * as vscode from 'vscode';

export class DiagnosticService {
    /**
     * Получает диагностические сообщения для указанного файла.
     * @param fileUri URI файла, для которого нужно получить диагностику.
     * @returns Строку с отформатированными проблемами или null, если проблем нет.
     */
    public static getDiagnosticsForFile(fileUri: vscode.Uri): string | null {
        const diagnostics = vscode.languages.getDiagnostics(fileUri);

        if (!diagnostics || diagnostics.length === 0) {
            return null;
        }

        const workspaceFolder = vscode.workspace.getWorkspaceFolder(fileUri);
        const relativePath = workspaceFolder 
            ? vscode.workspace.asRelativePath(fileUri, false) 
            : fileUri.fsPath;

        const formattedDiagnostics = diagnostics
            .map(d => {
                const severity = vscode.DiagnosticSeverity[d.severity].toUpperCase();
                // Добавляем 1 к строке и символу, так как они 0-индексированные
                const line = d.range.start.line + 1;
                const character = d.range.start.character + 1;
                return `- [${severity}] ${d.message} (at line ${line}, character ${character})`;
            })
            .join('\n');
            
        return `\n\nLINTING_ISSUES_DETECTED in ${relativePath}:\n${formattedDiagnostics}`;
    }

    /**
     * Небольшая задержка, чтобы дать время линтеру обработать изменения.
     * @param ms Миллисекунды для ожидания.
     */
    public static async waitForLinter(ms: number = 1500): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}