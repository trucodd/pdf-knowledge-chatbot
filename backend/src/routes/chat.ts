import { Router, Request, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pgPool } from '../config/database';
import { redisClient } from '../config/redis';
import { authenticate } from '../middleware/auth';
import { ChatResponse } from '../types';

const router = Router();

router.post('/ask', async (req: Request, res: Response) => {
  try {
    const { question, sessionId = uuidv4() } = req.body;

    if (!question || question.trim().length === 0) {
      return res.status(400).json({ error: 'Question is required' });
    }

    const messageId = uuidv4();
    const chatId = uuidv4();

    await pgPool.query(
      `INSERT INTO chats (id, session_id, question, answer, timestamp)
       VALUES ($1, $2, $3, $4, NOW())`,
      [chatId, sessionId, question, 'Processing...']
    );

    const subscriber = redisClient.duplicate();
    await subscriber.connect();

    const responsePromise = new Promise<ChatResponse>((resolve, reject) => {
      const timeout = setTimeout(() => {
        subscriber.quit();
        reject(new Error('Response timeout after 60 seconds'));
      }, 60000);

      subscriber.subscribe(`response_${messageId}`, (response) => {
        clearTimeout(timeout);
        subscriber.quit();
        try {
          const parsed = JSON.parse(response);
          resolve(parsed);
        } catch (error) {
          reject(new Error('Invalid response format'));
        }
      });
    });

    await redisClient.publish('chat_requests', JSON.stringify({
      type: 'ASK_QUESTION',
      question: question.trim(),
      sessionId,
      messageId,
      chatId
    }));

    const response = await responsePromise;

    await pgPool.query(
      `UPDATE chats 
       SET answer = $1, sources = $2, suggestions = $3 
       WHERE id = $4`,
      [
        response.answer,
        JSON.stringify(response.sources || []),
        JSON.stringify(response.suggestions || []),
        chatId
      ]
    );

    res.json({
      ...response,
      sessionId,
      chatId
    });
  } catch (error) {
    console.error('Chat error:', error);
    res.status(500).json({ 
      error: 'Internal server error',
      message: error instanceof Error ? error.message : 'Unknown error'
    });
  }
});

router.get('/history/:sessionId', async (req: Request, res: Response) => {
  try {
    const { sessionId } = req.params;

    if (
      !sessionId ||
      sessionId.length > 255 ||
      /[\u0000-\u001f\u007f]/.test(sessionId)
    ) {
      return res.json([]);
    }

    const result = await pgPool.query(
      `SELECT 
        id, question, answer, timestamp,
        sources, suggestions
       FROM chats
       WHERE session_id = $1
       ORDER BY timestamp ASC`,
      [sessionId]
    );

    res.json(result.rows);
  } catch (error) {
    console.error('History error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
