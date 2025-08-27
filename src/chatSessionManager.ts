// src/chatSessionManager.ts
import * as vscode from 'vscode';
import { ChatSession, IHistoryManager } from './interfaces';
import { ChatMessage } from './geminiService';

const SESSIONS_STORAGE_KEY = 'aiContextAgent.chatSessions';

export class ChatSessionManager implements IHistoryManager {
    private sessions: Map<string, ChatSession> = new Map();

    constructor(private workspaceState: vscode.Memento) {
        this.loadSessions();
    }

    private async loadSessions(): Promise<void> {
        const storedSessions = this.workspaceState.get<ChatSession[]>(SESSIONS_STORAGE_KEY, []);
        this.sessions.clear();
        for (const session of storedSessions) {
            this.sessions.set(session.id, session);
        }
    }

    private async saveSessions(): Promise<void> {
        const allSessions = Array.from(this.sessions.values());
        // Сортируем сессии по дате создания, самые новые вверху
        allSessions.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        await this.workspaceState.update(SESSIONS_STORAGE_KEY, allSessions);
    }

    public async getAllSessions(): Promise<ChatSession[]> {
        return Array.from(this.sessions.values()).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    }

    public async getSession(sessionId: string): Promise<ChatSession | undefined> {
        return this.sessions.get(sessionId);
    }

    public async createSession(firstMessage: ChatMessage): Promise<ChatSession> {
        const newId = Date.now().toString();
        const firstUserMessage = firstMessage.parts.find(p => p.text)?.text || 'New Chat';
        
        const newSession: ChatSession = {
            id: newId,
            title: firstUserMessage.substring(0, 50) + (firstUserMessage.length > 50 ? '...' : ''),
            messages: [firstMessage],
            createdAt: new Date().toISOString(),
        };

        this.sessions.set(newId, newSession);
        await this.saveSessions();
        return newSession;
    }
    
    public async addMessageToSession(sessionId: string, message: ChatMessage): Promise<ChatSession | undefined> {
        const session = this.sessions.get(sessionId);
        if (session) {
            session.messages.push(message);
            await this.updateSession(session);
            return session;
        }
        return undefined;
    }

    public async updateSession(session: ChatSession): Promise<void> {
        this.sessions.set(session.id, session);
        await this.saveSessions();
    }

    public async deleteSession(sessionId: string): Promise<void> {
        if (this.sessions.has(sessionId)) {
            this.sessions.delete(sessionId);
            await this.saveSessions();
        }
    }
    
    public async clearAllSessions(): Promise<void> {
        this.sessions.clear();
        await this.saveSessions();
    }
}