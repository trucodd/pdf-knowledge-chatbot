import asyncio
import json
import os
import logging
import hashlib
from typing import Dict, List, Any, Optional
from typing_extensions import TypedDict
from datetime import datetime

import redis.asyncio as redis
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

# LangChain imports
from langchain.text_splitter import RecursiveCharacterTextSplitter
from langchain_groq import ChatGroq
from langchain_huggingface import HuggingFaceEmbeddings
from langchain.schema import Document
from langchain_chroma import Chroma
from langchain_core.messages import HumanMessage

import chromadb

from langgraph.graph import StateGraph, END

class GraphState(TypedDict, total=False):
    question: str
    session_id: str
    contexts: List[Dict]
    answer: str
    suggestions: List[str]
    sources: List[Dict]
    error: Optional[str]

# Import checkpointer for memory
try:
    from langgraph.checkpoint.memory import MemorySaver
    HAS_MEMORY = True
except ImportError:
    HAS_MEMORY = False
    print("Warning: MemorySaver not available, running without memory")

# PDF processing
import pdfplumber

# Environment
from dotenv import load_dotenv

load_dotenv()

# Setup logging
logging.basicConfig(
    level=getattr(logging, os.getenv('LOG_LEVEL', 'INFO')),
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

# FastAPI app
app = FastAPI(
    title="Knowledge Base AI Service",
    description="AI service for processing documents and answering questions",
    version="1.0.0"
)

# CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Redis connection
redis_client = redis.Redis.from_url(
    os.getenv('REDIS_URL', 'redis://localhost:6379'),
    decode_responses=True
)

class DocumentProcessor:
    """Handles PDF processing and vector storage"""
    
    def __init__(self):
        self.text_splitter = RecursiveCharacterTextSplitter(
            chunk_size=1000,
            chunk_overlap=200,
            length_function=len,
            separators=["\n\n", "\n", " ", ""]
        )
        # Use free HuggingFace embeddings
        self.embedding_function = HuggingFaceEmbeddings(
            model_name="sentence-transformers/all-MiniLM-L6-v2"
        )
        self.vector_store = None
        self._initialize_vector_store()
    
    def _initialize_vector_store(self):
        """Initialize or load vector store"""
        persist_dir = os.getenv('CHROMA_PERSIST_DIR', './chroma_db')
        try:
            client_settings = chromadb.config.Settings(
                anonymized_telemetry=False,
                is_persistent=True,
                persist_directory=persist_dir,
            )
            self.vector_store = Chroma(
                persist_directory=persist_dir,
                embedding_function=self.embedding_function,
                collection_name="knowledge_base",
                client_settings=client_settings,
            )
            logger.info("Vector store initialized successfully")
        except Exception as e:
            logger.warning(f"Could not initialize vector store: {e}")
            self.vector_store = None
    
    async def process_pdf(self, file_path: str, document_id: str) -> List[Document]:
        """Extract text from PDF and create documents"""
        documents = []
        page_texts = []
        try:
            with pdfplumber.open(file_path) as pdf:
                for page_num, page in enumerate(pdf.pages, 1):
                    text = page.extract_text()
                    if text and text.strip():
                        page_texts.append(text)
                        doc = Document(
                            page_content=text,
                            metadata={
                                "document_id": document_id,
                                "page": page_num,
                                "source": file_path,
                                "total_pages": len(pdf.pages)
                            }
                        )
                        documents.append(doc)
            
            if not documents:
                raise ValueError("No text extracted from PDF")
            
            content_hash = hashlib.md5(
                "\n\n".join(page_texts).encode("utf-8")
            ).hexdigest()
            for doc in documents:
                doc.metadata["content_hash"] = content_hash
            
            chunks = self.text_splitter.split_documents(documents)
            logger.info(f"Split document {document_id} into {len(chunks)} chunks")
            return chunks
            
        except Exception as e:
            logger.error(f"Error processing PDF {file_path}: {e}")
            raise
    
    async def store_document(self, chunks: List[Document], document_id: str):
        """Store document chunks in vector database"""
        if not self.vector_store:
            self._initialize_vector_store()
            if not self.vector_store:
                raise RuntimeError("Vector store not available")
        
        try:
            # Delete existing chunks for this document
            await self.delete_document(document_id)
            
            # Delete any duplicate copies of the same content (regardless of document_id)
            content_hash = chunks[0].metadata.get("content_hash") if chunks else None
            if content_hash:
                self._delete_by_content_hash(content_hash)
            
            # Add new chunks (chromadb persists automatically)
            self.vector_store.add_documents(chunks)
            
            logger.info(f"Stored {len(chunks)} chunks for document {document_id}")
            
        except Exception as e:
            logger.error(f"Error storing document {document_id}: {e}")
            raise
    
    async def delete_document(self, document_id: str):
        """Delete document from vector store"""
        if not self.vector_store:
            return
        
        try:
            collection = self.vector_store._collection
            results = collection.get(where={"document_id": document_id})
            if results and results['ids']:
                collection.delete(ids=results['ids'])
                logger.info(f"Deleted {len(results['ids'])} chunks for document {document_id}")
        except Exception as e:
            logger.error(f"Error deleting document {document_id}: {e}")

    def _delete_by_content_hash(self, content_hash: str):
        """Delete any vectors whose content matches the given hash"""
        if not self.vector_store:
            return
        
        try:
            collection = self.vector_store._collection
            results = collection.get(where={"content_hash": content_hash})
            if results and results['ids']:
                collection.delete(ids=results['ids'])
                logger.info(
                    f"Deleted {len(results['ids'])} duplicate chunks for content_hash {content_hash[:8]}"
                )
        except Exception as e:
            logger.error(f"Error deleting by content hash {content_hash[:8]}: {e}")

class ChatService:
    """Handles chat interactions using LangGraph"""
    
    def __init__(self):
        # Initialize GROQ
        groq_api_key = os.getenv('GROQ_API_KEY')
        if not groq_api_key:
            logger.warning("GROQ_API_KEY not found in environment variables")
            logger.warning("Please set GROQ_API_KEY in .env file")
        
        self.llm = ChatGroq(
            temperature=0.7,
            model_name="openai/gpt-oss-20b",  # Free GROQ model
            groq_api_key=groq_api_key
        )
        self.processor = DocumentProcessor()
        self.workflow = self._create_workflow()
    
    def _create_workflow(self):
        """Create LangGraph workflow"""
        workflow = StateGraph(GraphState)
        
        # Define nodes
        workflow.add_node("retrieve", self._retrieve_node)
        workflow.add_node("generate_answer", self._generate_answer_node)
        workflow.add_node("generate_suggestions", self._generate_suggestions_node)
        
        # Define edges
        workflow.set_entry_point("retrieve")
        workflow.add_edge("retrieve", "generate_answer")
        workflow.add_edge("generate_answer", "generate_suggestions")
        workflow.add_edge("generate_suggestions", END)
        
        # Compile with or without memory
        if HAS_MEMORY:
            try:
                memory = MemorySaver()
                return workflow.compile(checkpointer=memory)
            except Exception as e:
                logger.warning(f"Could not compile with memory: {e}")
                return workflow.compile()
        else:
            logger.info("Running without memory persistence")
            return workflow.compile()
    
    async def _retrieve_node(self, state: Dict) -> Dict:
        """Retrieve relevant context from vector store"""
        question = state.get("question", "")
        
        try:
            if not self.processor.vector_store:
                return {**state, "contexts": [], "error": "Vector store not available"}
            
            # Search for similar documents
            results = self.processor.vector_store.similarity_search_with_score(
                question,
                k=5
            )
            
            contexts = []
            for doc, score in results:
                contexts.append({
                    "content": doc.page_content,
                    "metadata": doc.metadata,
                    "score": float(score)
                })
            
            return {**state, "contexts": contexts}
            
        except Exception as e:
            logger.error(f"Retrieval error: {e}")
            return {**state, "contexts": [], "error": str(e)}
    
    async def _generate_answer_node(self, state: Dict) -> Dict:
        """Generate answer using LLM with context"""
        question = state.get("question", "")
        contexts = state.get("contexts", [])
        
        if not contexts:
            answer = "I couldn't find relevant information in the knowledge base to answer your question."
            return {**state, "answer": answer, "sources": []}
        
        # Prepare context
        context_parts = []
        sources = []
        seen_sources = set()
        
        for ctx in contexts[:3]:  # Use top 3
            source = ctx['metadata'].get('source', 'Unknown')
            page = ctx['metadata'].get('page', 'N/A')
            source_key = f"{source}_{page}"
            
            if source_key not in seen_sources:
                seen_sources.add(source_key)
                context_parts.append(
                    f"[From {source} page {page}]\n{ctx['content']}"
                )
                sources.append({
                    "source": source,
                    "page": page,
                    "score": ctx.get('score', 0)
                })
        
        context_text = "\n\n".join(context_parts)
        
        prompt = f"""Based on the following documents, answer the question. 
If the answer is not in the documents, say so clearly.

Context:
{context_text}

Question: {question}

Answer:"""
        
        try:
            response = await self.llm.ainvoke([HumanMessage(content=prompt)])
            answer = response.content.strip()
            
            return {**state, "answer": answer, "sources": sources}
            
        except Exception as e:
            logger.error(f"Answer generation error: {e}")
            return {**state, "answer": "I encountered an error generating the answer.", "sources": []}
    
    async def _generate_suggestions_node(self, state: Dict) -> Dict:
        """Generate follow-up questions"""
        question = state.get("question", "")
        answer = state.get("answer", "")
        contexts = state.get("contexts", [])
        
        try:
            # Prepare context summary for suggestions
            context_summary = ""
            if contexts:
                top_contexts = contexts[:2]
                context_summary = "\n".join([
                    ctx['content'][:200] for ctx in top_contexts
                ])
            
            prompt = f"""Based on the following conversation and context, suggest 3-5 relevant follow-up questions.

Question: {question}
Answer: {answer}
Context: {context_summary if context_summary else 'No specific context available'}

Return only the questions, one per line, without numbering."""

            response = await self.llm.ainvoke([HumanMessage(content=prompt)])
            suggestions_text = response.content.strip()
            
            # Parse suggestions
            suggestions = []
            for line in suggestions_text.split('\n'):
                line = line.strip()
                if line and len(line) > 5:
                    # Remove numbering if present
                    if line[0].isdigit() and '. ' in line[:3]:
                        line = line.split('. ', 1)[-1]
                    suggestions.append(line)
            
            # Limit to 5 suggestions
            suggestions = suggestions[:5]
            
            # If no suggestions generated, provide defaults
            if not suggestions:
                suggestions = [
                    "What else would you like to know about this topic?",
                    "Can you provide more details about your question?",
                    "Would you like me to explain a specific part?",
                    "Is there anything else I can help with?",
                    "Would you like more examples or case studies?"
                ]
            
            return {**state, "suggestions": suggestions}
            
        except Exception as e:
            logger.error(f"Suggestions generation error: {e}")
            return {**state, "suggestions": [
                "What would you like to know more about?",
                "Can I help with anything else?",
                "Would you like more information on this topic?"
            ]}
    
    async def process_question(self, question: str, session_id: str) -> Dict:
        """Process a question through the LangGraph workflow"""
        try:
            # Initialize state
            state = {
                "question": question,
                "session_id": session_id,
                "contexts": [],
                "answer": "",
                "suggestions": [],
                "sources": [],
                "error": None
            }
            
            # Run workflow
            config = {"configurable": {"thread_id": session_id}}
            result = await self.workflow.ainvoke(state, config=config)
            if not result:
                raise RuntimeError("Workflow returned no result")
            
            return {
                "answer": result.get("answer", ""),
                "suggestions": result.get("suggestions", []),
                "sources": result.get("sources", []),
                "context_used": len(result.get("contexts", []))
            }
            
        except Exception as e:
            logger.error(f"Question processing error: {e}")
            return {
                "answer": "I encountered an error processing your question. Please try again.",
                "suggestions": [],
                "sources": [],
                "context_used": 0
            }

# Initialize services
document_processor = DocumentProcessor()
chat_service = ChatService()

# Pydantic models
class QuestionRequest(BaseModel):
    question: str
    session_id: str

class DocumentProcessRequest(BaseModel):
    document_id: str
    file_path: str
    file_name: str

@app.on_event("startup")
async def startup_event():
    """Initialize Redis subscribers on startup"""
    asyncio.create_task(redis_listener())
    logger.info("AI Service started successfully")

async def redis_listener():
    """Listen for Redis messages"""
    try:
        pubsub = redis_client.pubsub()
        
        # Subscribe to channels
        await pubsub.subscribe("document_processing")
        await pubsub.subscribe("chat_requests")
        
        logger.info("Redis listener started, subscribed to document_processing and chat_requests")
        
        async for message in pubsub.listen():
            if message['type'] == 'message':
                try:
                    data = json.loads(message['data'])
                    channel = message['channel']
                    
                    if channel == 'document_processing':
                        await handle_document_processing(data)
                    elif channel == 'chat_requests':
                        await handle_chat_request(data)
                        
                except json.JSONDecodeError as e:
                    logger.error(f"JSON decode error: {e}")
                except Exception as e:
                    logger.error(f"Error handling message: {e}")
                    
    except Exception as e:
        logger.error(f"Redis listener error: {e}")
        # Attempt to reconnect after delay
        await asyncio.sleep(5)
        asyncio.create_task(redis_listener())

async def handle_document_processing(data: Dict):
    """Handle document processing requests"""
    try:
        doc_type = data.get('type')
        document_id = data.get('documentId')
        
        if not document_id:
            logger.error("Missing documentId in processing request")
            return
        
        if doc_type in ['PROCESS_DOCUMENT', 'REPROCESS_DOCUMENT']:
            file_path = data.get('filePath')
            file_name = data.get('fileName', 'unknown.pdf')
            
            if not file_path:
                logger.error(f"Missing filePath for document {document_id}")
                await redis_client.publish(
                    'document_processing_response',
                    json.dumps({
                        'type': 'PROCESS_ERROR',
                        'documentId': document_id,
                        'error': 'Missing file path'
                    })
                )
                return
            
            logger.info(f"Processing document {document_id}: {file_name}")
            
            try:
                # Process PDF
                chunks = await document_processor.process_pdf(file_path, document_id)
                
                # Store in vector database
                await document_processor.store_document(chunks, document_id)
                
                # Send success notification
                await redis_client.publish(
                    'document_processing_response',
                    json.dumps({
                        'type': 'PROCESS_COMPLETE',
                        'documentId': document_id,
                        'status': 'completed',
                        'chunks': len(chunks)
                    })
                )
                
                logger.info(f"Document {document_id} processed successfully with {len(chunks)} chunks")
                
            except Exception as e:
                logger.error(f"Document processing error for {document_id}: {e}")
                await redis_client.publish(
                    'document_processing_response',
                    json.dumps({
                        'type': 'PROCESS_ERROR',
                        'documentId': document_id,
                        'error': str(e)
                    })
                )
        
        elif doc_type == 'DELETE_DOCUMENT':
            await document_processor.delete_document(document_id)
            logger.info(f"Document {document_id} deleted from vector store")
            
    except Exception as e:
        logger.error(f"Document processing handler error: {e}")

async def handle_chat_request(data: Dict):
    """Handle chat requests"""
    try:
        question = data.get('question')
        session_id = data.get('sessionId')
        message_id = data.get('messageId')
        chat_id = data.get('chatId')
        
        if not question or not session_id:
            logger.error("Missing required fields in chat request")
            return
        
        logger.info(f"Processing chat request: session={session_id}")
        
        # Process question through LangGraph
        result = await chat_service.process_question(question, session_id)
        
        # Prepare response
        response = {
            'answer': result['answer'],
            'suggestions': result['suggestions'],
            'sources': result['sources'],
            'context_used': result['context_used'],
            'sessionId': session_id,
            'chatId': chat_id
        }
        
        # Send response back
        response_channel = f'response_{message_id}' if message_id else 'chat_responses'
        await redis_client.publish(
            response_channel,
            json.dumps(response)
        )
        
        logger.info(f"Chat response sent for session {session_id}")
        
    except Exception as e:
        logger.error(f"Chat request handler error: {e}")
        if message_id:
            await redis_client.publish(
                f'response_{message_id}',
                json.dumps({
                    'error': str(e),
                    'answer': 'I encountered an error processing your question. Please try again.',
                    'suggestions': [],
                    'sources': [],
                    'context_used': 0
                })
            )

@app.get("/health")
async def health_check():
    """Health check endpoint"""
    try:
        redis_status = "connected" if await redis_client.ping() else "disconnected"
    except:
        redis_status = "disconnected"
    
    return {
        "status": "healthy",
        "timestamp": datetime.now().isoformat(),
        "redis": redis_status,
        "version": "1.0.0"
    }

@app.post("/process-document")
async def process_document(request: DocumentProcessRequest):
    """Direct API endpoint for document processing"""
    try:
        chunks = await document_processor.process_pdf(
            request.file_path,
            request.document_id
        )
        await document_processor.store_document(chunks, request.document_id)
        return {
            "status": "success",
            "document_id": request.document_id,
            "chunks": len(chunks)
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.post("/ask")
async def ask_question(request: QuestionRequest):
    """Direct API endpoint for questions"""
    try:
        result = await chat_service.process_question(
            request.question,
            request.session_id
        )
        return result
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "main:app",
        host="0.0.0.0",
        port=8000,
        reload=True,
        log_level="info"
    )
