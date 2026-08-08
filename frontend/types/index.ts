export interface Document {
  id: string;
  file_name: string;
  file_path: string;
  upload_date: string;
  processing_status: 'pending' | 'processing' | 'completed' | 'error';
  chunk_count?: number;
}

export interface ChatMessage {
  id: string;
  session_id: string;
  question: string;
  answer: string;
  timestamp: string;
  sources?: Source[];
  suggestions?: string[];
}

export interface Source {
  source: string;
  page: number;
  score: number;
}

export interface ChatResponse {
  answer: string;
  suggestions: string[];
  sources: Source[];
  context_used: number;
}
