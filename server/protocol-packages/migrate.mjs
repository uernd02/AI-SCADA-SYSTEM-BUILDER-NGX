import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Pool} from 'pg';
import {databaseConfig,ensureDatabase} from '../postgresConfig.mjs';
import {migrateDevices} from '../device-catalog/migrate.mjs';
import {transaction,migrateLayer1,migrateLayer2,migrateLayer3,migrateLayer4} from '../device-knowledge-catalog/catalog.mjs';
import {BuilderProjectRepository} from '../projects/postgresRepository.mjs';

export async function migrateCommunicationCatalog(pool) {
  await migrateDevices(pool,{catalog:true});
  await transaction(pool,async client=>{
    await client.query("SELECT pg_advisory_xact_lock(hashtext('ngx-communication-catalog'))");
    await migrateLayer1(client);
    await migrateLayer2(client);
    await migrateLayer3(client);
    await migrateLayer4(client);
    await client.query(await readFile(new URL('../device-config/review/profileModels.sql',import.meta.url),'utf8'));
    await client.query(await readFile(new URL('./schema.sql',import.meta.url),'utf8'));
  });
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const config=databaseConfig();
  if (!process.env.DB_NAME) throw new Error('Set DB_NAME to the main builder database.');
  await ensureDatabase();
  const pool=new Pool(config);
  try {
    const projects=new BuilderProjectRepository(path.join(process.env.NGX_DATA_DIR || 'data','projects.sqlite'),pool);
    await projects.initialize();
    await migrateCommunicationCatalog(pool);
    console.log('Builder projects and communication catalog are ready.');
  } finally { await pool.end(); }
}
