'use client';

import { useState, useRef, useEffect } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { chatApi } from '@/lib/api';
import { ChatMessage, ChatResponse } from '@/types';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Send, Loader2, Bot, User, Sparkles, FileText } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import { cn } from '@/lib/utils';

export default function ChatInterface() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [sessionId, setSessionId] = useState<string>(() =>
    typeof window === 'undefined'
      ? uuidv4()
      : localStorage.getItem('chat_session_id') || uuidv4()
  );
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [historyError, setHistoryError] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    localStorage.setItem('chat_session_id', sessionId);
    loadChatHistory();
  }, [sessionId]);

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const loadChatHistory = async (retried = false) => {
    try {
      const response = await chatApi.history(sessionId);
      const history = Array.isArray(response.data) ? response.data : [];
      setMessages(history);
      const lastMessage = history[history.length - 1];
      if (lastMessage?.suggestions) {
        setSuggestions(lastMessage.suggestions);
      }
      setHistoryError(false);
    } catch (error) {
      console.error('Failed to load chat history:', error);
      if (!retried) {
        setTimeout(() => loadChatHistory(true), 1500);
      } else {
        setHistoryError(true);
      }
    }
  };

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;

    const question = input.trim();
    setInput('');
    setIsLoading(true);
    setSuggestions([]);

    const userMessage: ChatMessage = {
      id: uuidv4(),
      session_id: sessionId,
      question: question,
      answer: '...',
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMessage]);

    try {
      const response = await chatApi.ask(question, sessionId);
      const data = response.data;

      const aiMessage: ChatMessage = {
        id: uuidv4(),
        session_id: sessionId,
        question: question,
        answer: data.answer,
        timestamp: new Date().toISOString(),
        sources: data.sources,
        suggestions: data.suggestions,
      };

      setMessages((prev) => {
        const updated = [...prev];
        updated[updated.length - 1] = aiMessage;
        return updated;
      });

      if (data.suggestions && data.suggestions.length > 0) {
        setSuggestions(data.suggestions);
      }
    } catch (error) {
      console.error('Failed to get response:', error);
      setMessages((prev) => {
        const updated = [...prev];
        updated[updated.length - 1] = {
          ...updated[updated.length - 1],
          answer: 'Sorry, I encountered an error. Please try again.',
        };
        return updated;
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleSuggestionClick = (suggestion: string) => {
    setInput(suggestion);
    inputRef.current?.focus();
  };

  const handleNewChat = () => {
    const newSessionId = uuidv4();
    setSessionId(newSessionId);
    setMessages([]);
    setSuggestions([]);
    localStorage.setItem('chat_session_id', newSessionId);
  };

  return (
    <div className="flex flex-col h-[calc(100vh-12rem)]">
      <div className="flex justify-between items-center mb-4">
        <h2 className="text-xl font-semibold text-gray-900 dark:text-white">
          AI Assistant
        </h2>
        <Button variant="outline" onClick={handleNewChat}>
          New Chat
        </Button>
      </div>

      {historyError && (
        <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-sm text-red-700 dark:text-red-300">
          Failed to load chat history. Showing a new conversation — your previous
          messages may be missing.
        </div>
      )}

      <Card className="flex-1 overflow-y-auto p-4 space-y-4 min-h-[400px] bg-gray-50 dark:bg-gray-900">
        {messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center text-gray-500 dark:text-gray-400">
            <Bot className="w-16 h-16 mb-4 text-gray-400" />
            <h3 className="text-xl font-semibold mb-2">Welcome to AI Knowledge Base</h3>
            <p className="max-w-md">
              Ask me anything about the documents in the knowledge base.
              I'll provide answers with sources and suggest follow-up questions.
            </p>
          </div>
        ) : (
          messages.map((message, index) => (
            <div
              key={message.id}
              className={cn(
                'flex gap-3 p-3 rounded-lg',
                message.question === messages[index - 1]?.question
                  ? 'bg-gray-100 dark:bg-gray-800'
                  : 'bg-white dark:bg-gray-800'
              )}
            >
              <div className="flex-shrink-0">
                {message.question === messages[index - 1]?.question ? (
                  <Bot className="w-6 h-6 text-blue-600" />
                ) : (
                  <User className="w-6 h-6 text-gray-600" />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm text-gray-500 dark:text-gray-400 mb-1">
                  {message.question === messages[index - 1]?.question ? 'AI Assistant' : 'You'}
                </div>
                <div className="prose dark:prose-invert max-w-none">
                  {message.question === messages[index - 1]?.question ? (
                    message.answer === '...' ? (
                      <div className="flex items-center gap-2 text-gray-500">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Thinking...</span>
                      </div>
                    ) : (
                      <>
                        <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw]}>
                          {message.answer}
                        </ReactMarkdown>
                        {message.sources && message.sources.length > 0 && (
                          <div className="mt-4 p-3 bg-gray-100 dark:bg-gray-800 rounded-lg">
                            <h4 className="text-sm font-semibold mb-2 flex items-center gap-2">
                              <FileText className="w-4 h-4" />
                              Sources
                            </h4>
                            <ul className="space-y-1 text-sm">
                              {message.sources.map((source, idx) => (
                                <li key={idx} className="flex justify-between items-center text-gray-600 dark:text-gray-400">
                                  <span>{source.source}</span>
                                  <span className="text-xs">
                                    Page {source.page} • Score: {(source.score * 100).toFixed(1)}%
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </>
                    )
                  ) : (
                    <div className="text-gray-900 dark:text-white">{message.question}</div>
                  )}
                </div>
              </div>
            </div>
          ))
        )}
        <div ref={messagesEndRef} />
      </Card>

      {suggestions.length > 0 && (
        <div className="mt-4 p-4 bg-blue-50 dark:bg-blue-900/20 rounded-lg">
          <div className="flex items-center gap-2 mb-2">
            <Sparkles className="w-4 h-4 text-blue-600" />
            <h4 className="text-sm font-semibold text-blue-900 dark:text-blue-100">
              Suggested Follow-up Questions
            </h4>
          </div>
          <div className="flex flex-wrap gap-2">
            {suggestions.map((suggestion, index) => (
              <Button
                key={index}
                variant="outline"
                size="sm"
                className="text-sm"
                onClick={() => handleSuggestionClick(suggestion)}
              >
                {suggestion}
              </Button>
            ))}
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-4 flex gap-2">
        <Input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask a question about your documents..."
          className="flex-1"
          disabled={isLoading}
        />
        <Button type="submit" disabled={isLoading || !input.trim()}>
          {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
        </Button>
      </form>
    </div>
  );
}
