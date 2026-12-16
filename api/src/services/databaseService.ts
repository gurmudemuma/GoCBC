// Ethiopian Coffee Export Consortium Blockchain System (CECBS)
// Database Service - PostgreSQL Only

import { Pool, PoolClient, QueryResult } from 'pg';
import { logger } from '../utils/logger';

export class DatabaseService {
  private static instance: DatabaseService;
  private pgPool: Pool | null = null;
  private connectionPromise: Promise<void> | null = null;
  private connected = false;

  private constructor() {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(
        'DATABASE_URL is required. Refusing to start with implicit default database credentials.'
      );
    }

    this.pgPool = new Pool({
      connectionString,
      connectionTimeoutMillis: 2000,
      idleTimeoutMillis: 30000,
      max: 20,
      statement_timeout: 30000,
      query_timeout: 30000,
    });

    this.pgPool.on('connect', () => {
      logger.info('✅ PostgreSQL connection established');
    });

    this.pgPool.on('error', (err) => {
      this.connected = false;
      logger.error('PostgreSQL pool error:', err);
    });

    // Keep the initial connection attempt visible, while every query also
    // awaits this promise so migrations cannot race the database startup.
    const initialConnection = this.connect();
    this.connectionPromise = initialConnection;
    initialConnection.catch(err => {
      logger.error('Failed to initialize database connection:', err);
    });
  }

  public static getInstance(): DatabaseService {
    if (!DatabaseService.instance) {
      DatabaseService.instance = new DatabaseService();
    }
    return DatabaseService.instance;
  }

  public isConnected(): boolean {
    return this.connected;
  }

  private async connect(): Promise<void> {
    if (!this.pgPool) {
      throw new Error('PostgreSQL pool is not initialized');
    }

    const maxAttempts = Math.max(1, Number(process.env.DATABASE_CONNECT_ATTEMPTS) || 30);
    const retryDelayMs = Math.max(250, Number(process.env.DATABASE_CONNECT_RETRY_MS) || 2000);
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        await this.pgPool.query('SELECT 1');
        this.connected = true;
        logger.info('✅ PostgreSQL connection test successful');
        return;
      } catch (error) {
        this.connected = false;
        lastError = error;
        if (attempt === maxAttempts) break;

        logger.warn(`PostgreSQL is not ready yet (${attempt}/${maxAttempts}); retrying in ${retryDelayMs}ms`);
        await new Promise(resolve => setTimeout(resolve, retryDelayMs));
      }
    }

    const detail = lastError instanceof Error ? `: ${lastError.message}` : '';
    throw new Error(`PostgreSQL did not become ready after ${maxAttempts} attempts${detail}`);
  }

  private async ensureConnected(): Promise<void> {
    if (this.connected) return;
    if (!this.connectionPromise) this.connectionPromise = this.connect();

    try {
      await this.connectionPromise;
    } catch (error) {
      this.connectionPromise = null;
      throw error;
    }
  }

  /**
   * Execute a query with parameters
   */
  public async query(text: string, params?: any[]): Promise<QueryResult> {
    await this.ensureConnected();
    if (!this.pgPool) throw new Error('Database pool is not initialized');
    
    try {
      // Add explicit timeout to query execution
      const result = await Promise.race([
        this.pgPool.query(text, params),
        new Promise<never>((_, reject) => 
          setTimeout(() => reject(new Error('Query timeout after 30 seconds')), 30000)
        )
      ]);
      return result;
    } catch (error: any) {
      logger.error('Query error:', { text, params, error: error.message });
      throw error;
    }
  }

  /**
   * Execute a query and return rows
   */
  public async all(sql: string, params: any[] = []): Promise<any[]> {
    const result = await this.query(sql, params);
    return result.rows;
  }

  /**
   * Execute a query and return a single row
   */
  public async get(sql: string, params: any[] = []): Promise<any | undefined> {
    const result = await this.query(sql, params);
    return result.rows[0];
  }

  /**
   * Execute an INSERT/UPDATE/DELETE query
   */
  public async run(sql: string, params: any[] = []): Promise<QueryResult> {
    return await this.query(sql, params);
  }

  /**
   * Get a client from the pool for transactions
   */
  public async getClient(): Promise<PoolClient> {
    await this.ensureConnected();
    if (!this.pgPool) throw new Error('Database pool is not initialized');
    return await this.pgPool.connect();
  }

  /**
   * Execute a transaction
   */
  public async transaction<T>(callback: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.getClient();
    
    try {
      await client.query('BEGIN');
      const result = await callback(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Close the database connection
   */
  public async close(): Promise<void> {
    if (this.pgPool) {
      await this.pgPool.end();
      this.pgPool = null;
      this.connected = false;
      this.connectionPromise = null;
      logger.info('Database connection closed');
    }
  }
}

export default DatabaseService;
