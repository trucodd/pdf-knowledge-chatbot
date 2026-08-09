# PDF Knowledge Chatbot

**Stack:** Next.js, Node.js/Express, FastAPI, LangChain, Groq, ChromaDB, PostgreSQL, Redis

## Setup

### 1. Infrastructure
```bash
docker-compose up -d
```

### 2. Backend
```bash
cd backend
cp .env.example .env   # fill in values
npm install
npm run migrate
npm run dev            # http://localhost:5000
```

### 3. Python AI service
```bash
cd python-ai
cp .env.example .env   # fill in GROQ_API_KEY
python -m venv venv && source venv/bin/activate  # Windows: venv\Scripts\activate
pip install -r requirements.txt
uvicorn main:app --reload  # http://localhost:8000
```

### 4. Frontend
```bash
cd frontend
npm install
npm run dev            # http://localhost:3000
```


