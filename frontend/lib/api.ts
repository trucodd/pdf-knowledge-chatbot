import axios from 'axios';
import { Document, ChatResponse } from '@/types';

const API_BASE_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  headers: { 'Content-Type': 'application/json' },
});

apiClient.interceptors.request.use((config) => {
  const token = localStorage.getItem('auth_token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

export const authApi = {
  login: (email: string, password: string) =>
    apiClient.post('/auth/login', { email, password }),
};

export const documentApi = {
  upload: (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return apiClient.post('/documents/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
  list: () => apiClient.get<Document[]>('/documents'),
  delete: (id: string) => apiClient.delete(`/documents/${id}`),
  reprocess: (id: string) => apiClient.post(`/documents/${id}/reprocess`),
};

export const chatApi = {
  ask: (question: string, sessionId?: string) =>
    apiClient.post<ChatResponse>('/chat/ask', { question, sessionId }),
  history: (sessionId: string) =>
    apiClient.get(`/chat/history/${sessionId}`),
};
