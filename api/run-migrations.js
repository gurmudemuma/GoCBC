const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

async function runMigrations() {
    const databaseUrl = process.env.DATABASE_URL || process.argv[2];
    const migrationsDir = path.join('/app', 'dist', 'migrations');
    
    if (!databaseUrl) {
        console.error('DATABASE_URL not provided');
        process.exit(1);
    }
    
    const pool = new Pool({ connectionString: databaseUrl });
    
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS _schema_migrations (
                migration_name VARCHAR(255) PRIMARY KEY,
                applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
        `);
        
        const { rows: applied } = await pool.query(
            'SELECT migration_name FROM _schema_migrations ORDER BY migration_name'
        );
        const appliedSet = new Set(applied.map(r => r.migration_name));
        
        const files = fs.readdirSync(migrationsDir)
            .filter(f => f.endsWith('.sql'))
            .sort();
        
        console.log(`Found ${files.length} migration file(s)`);
        
        let appliedCount = 0;
        let skippedCount = 0;
        
        for (const file of files) {
            const migrationName = file.replace('.sql', '');
            
            if (appliedSet.has(migrationName)) {
                console.log(`  Skipping: ${migrationName}`);
                skippedCount++;
                continue;
            }
            
            console.log(`  Applying: ${migrationName}`);
            
            const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
            
            try {
                await pool.query('BEGIN');
                await pool.query(sql);
                await pool.query(
                    'INSERT INTO _schema_migrations (migration_name) VALUES ($1)',
                    [migrationName]
                );
                await pool.query('COMMIT');
                console.log(`  Applied: ${migrationName}`);
                appliedCount++;
            } catch (error) {
                await pool.query('ROLLBACK');
                console.error(`  Failed: ${migrationName}`);
                console.error(`  Error: ${error.message}`);
                process.exit(1);
            }
        }
        
        if (appliedCount > 0) {
            console.log(`\nSuccessfully applied ${appliedCount} migration(s)`);
        } else {
            console.log(`\nAll migrations up to date (${skippedCount} already applied)`);
        }
        
    } catch (error) {
        console.error('Migration error:', error.message);
        process.exit(1);
    } finally {
        await pool.end();
    }
}

runMigrations();
