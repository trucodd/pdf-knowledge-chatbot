export interface User {
  id: string;
  email: string;
  password: string;
  created_at: Date;
}

export interface Document {
  id: string;
  file_name: string;
  file_path: string;
  upload_date: Date;
  processing_status: 'pending' | 'processing' | 'completed' | 'error';
  chunk_count?: number;
}

export interface Chat {
  id: string;
  session_id: string;
  question: string;
  answer: string;
  timestamp: Date;
  sources?: Source[];
  suggestions?: string[];
}

export interface Source {
  source: string;
  page: number;
  score: number;
}

export interface JwtPayload {
  userId: string;
  email: string;
}

export interface ChatResponse {
  answer: string;
  suggestions: string[];
  sources: Source[];
  context_used: number;
}
