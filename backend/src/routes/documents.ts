import { Router, Request, Response } from 'express';
import multer from 'multer';
import { v4 as uuidv4 } from 'uuid';
import { pgPool } from '../config/database';
import { redisClient } from '../config/redis';
import { authenticate } from '../middleware/auth';
import fs from 'fs/promises';
import path from 'path';

const router = Router();

const storage = multer.diskStorage({
  destination: async (req, file, cb) => {
    const uploadDir = path.join(__dirname, '../../uploads');
    try {
      await fs.mkdir(uploadDir, { recursive: true });
      cb(null, uploadDir);
    } catch (error) {
      cb(error as Error, '');
    }
  },
  filename: (req, file, cb) => {
    const uniqueName = `${uuidv4()}-${file.originalname}`;
    cb(null, uniqueName);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new Error('Only PDF files are allowed'));
    }
  }
});

router.post('/upload', authenticate, upload.single('file'), async (req: Request, res: Response) => {
  try {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const documentId = uuidv4();
    const fileName = file.originalname;
    const filePath = file.path;

    await pgPool.query(
      `INSERT INTO documents (id, file_name, file_path, upload_date, processing_status)
       VALUES ($1, $2, $3, NOW(), 'pending')`,
      [documentId, fileName, filePath]
    );

    await redisClient.publish('document_processing', JSON.stringify({
      type: 'PROCESS_DOCUMENT',
      documentId,
      filePath,
      fileName
    }));

    // Subscribe to processing response for this document
    const subscriber = redisClient.duplicate();
    await subscriber.connect();
    await subscriber.subscribe('document_processing_response', async (message) => {
      try {
        const data = JSON.parse(message);
        if (data.documentId !== documentId) return;
        await subscriber.unsubscribe('document_processing_response');
        await subscriber.quit();
        if (data.type === 'PROCESS_COMPLETE') {
          await pgPool.query(
            `UPDATE documents SET processing_status = 'completed' WHERE id = $1`,
            [documentId]
          );
        } else if (data.type === 'PROCESS_ERROR') {
          await pgPool.query(
            `UPDATE documents SET processing_status = 'failed', error_message = $1 WHERE id = $2`,
            [data.error, documentId]
          );
        }
      } catch (err) {
        console.error('Processing response handler error:', err);
      }
    });

    res.status(201).json({
      id: documentId,
      fileName,
      status: 'pending',
      message: 'Document uploaded and processing started'
    });
  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/', authenticate, async (req: Request, res: Response) => {
  try {
    const result = await pgPool.query(
      `SELECT 
        d.id, d.file_name, d.upload_date, d.processing_status, d.error_message,
        COUNT(c.id) as chunk_count
       FROM documents d
       LEFT JOIN chunks c ON d.id = c.document_id
       GROUP BY d.id
       ORDER BY d.upload_date DESC`
    );
    res.json(result.rows);
  } catch (error) {
    console.error('List documents error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.delete('/:id', authenticate, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const result = await pgPool.query(
      'SELECT file_path FROM documents WHERE id = $1',
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Document not found' });
    }

    const filePath = result.rows[0].file_path;
    try {
      await fs.unlink(filePath);
    } catch (error) {
      console.warn('File deletion warning:', error);
    }

    await pgPool.query('DELETE FROM documents WHERE id = $1', [id]);

    await redisClient.publish('document_processing', JSON.stringify({
      type: 'DELETE_DOCUMENT',
      documentId: id
    }));

    res.json({ message: 'Document deleted successfully' });
  } catch (error) {
    console.error('Delete error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/:id/reprocess', authenticate, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    const result = await pgPool.query(
      'SELECT file_path, file_name FROM documents WHERE id = $1',
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Document not found' });
    }

    const doc = result.rows[0];
    await pgPool.query('DELETE FROM chunks WHERE document_id = $1', [id]);
    await pgPool.query(
      'UPDATE documents SET processing_status = $1, error_message = NULL WHERE id = $2',
      ['pending', id]
    );

    await redisClient.publish('document_processing', JSON.stringify({
      type: 'REPROCESS_DOCUMENT',
      documentId: id,
      filePath: doc.file_path,
      fileName: doc.file_name
    }));

    // Subscribe to processing response
    const subscriber = redisClient.duplicate();
    await subscriber.connect();
    await subscriber.subscribe('document_processing_response', async (message) => {
      try {
        const data = JSON.parse(message);
        if (data.documentId !== id) return;
        await subscriber.unsubscribe('document_processing_response');
        await subscriber.quit();
        if (data.type === 'PROCESS_COMPLETE') {
          await pgPool.query(
            `UPDATE documents SET processing_status = 'completed' WHERE id = $1`, [id]
          );
        } else if (data.type === 'PROCESS_ERROR') {
          await pgPool.query(
            `UPDATE documents SET processing_status = 'failed', error_message = $1 WHERE id = $2`,
            [data.error, id]
          );
        }
      } catch (err) {
        console.error('Reprocess response handler error:', err);
      }
    });

    res.json({ message: 'Document reprocessing started' });
  } catch (error) {
    console.error('Reprocess error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
