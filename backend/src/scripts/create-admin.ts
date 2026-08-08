import bcrypt from 'bcryptjs';
import { pgPool } from '../config/database';
import readline from 'readline';

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

const prompt = (query: string): Promise<string> => {
  return new Promise((resolve) => {
    rl.question(query, resolve);
  });
};

async function createAdmin() {
  try {
    const email = await prompt('Enter admin email: ');
    const password = await prompt('Enter admin password: ');
    
    if (!email || !password) {
      console.error('❌ Email and password are required');
      process.exit(1);
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    
    await pgPool.query(
      `INSERT INTO users (email, password) 
       VALUES ($1, $2) 
       ON CONFLICT (email) DO UPDATE SET password = $2`,
      [email.toLowerCase(), hashedPassword]
    );

    console.log(`✅ Admin user created/updated: ${email}`);
  } catch (error) {
    console.error('❌ Error creating admin:', error);
  } finally {
    rl.close();
    await pgPool.end();
  }
}

createAdmin();
