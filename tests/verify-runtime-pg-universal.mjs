// Verification Suite: Universal PostgreSQL Connection URL & IEC 62443 Strict TLS Hardening
// Validates Neon, AWS RDS, Azure Flexible Server, VPS, and On-Prem PostgreSQL configurations,
// strict fail-secure TLS defaults, loopback ergonomics, discrete PG*/DB_* fallbacks,
// and zero credential leakage across errors, redactSecret, and configSummary/getConfigSummary.

import assert from 'node:assert/strict';

import {
  createPgPool,
  isLoopbackHost,
  redactSecret,
  resolvePgConfig,
} from '../modules/runtime-pg/infrastructure/pgPool.mjs';

async function test(name, fn) {
  await fn();
  console.log(`  PASS: ${name}`);
}

async function main() {
  console.log('=== Universal PostgreSQL Adapter & IEC 62443 TLS Verification ===');

  // 1. Neon DATABASE_URL with percent-encoded password chars & sslmode=require
  await test('Neon DATABASE_URL parses special encoded chars and enforces strict TLS', () => {
    const cfg = resolvePgConfig({
      env: {
        DATABASE_URL:
          'postgresql://neondb_owner:npg_Abc%40123%23xyz%2F99%25@ep-cool-hill-a1b2c3-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require',
      },
    });
    assert.equal(cfg.host, 'ep-cool-hill-a1b2c3-pooler.us-east-2.aws.neon.tech');
    assert.equal(cfg.port, 5432);
    assert.equal(cfg.user, 'neondb_owner');
    assert.equal(cfg.password, 'npg_Abc@123#xyz/99%');
    assert.equal(cfg.database, 'neondb');
    assert.deepEqual(cfg.ssl, { rejectUnauthorized: true });
    assert.equal(cfg.applicationName, 'ngx-runtime-pg');
  });

  // 2. AWS RDS postgres:// URL with verify-full & application_name
  await test('AWS RDS postgres:// URL parses port, verify-full TLS, and application_name', () => {
    const cfg = resolvePgConfig({
      env: {
        DATABASE_URL:
          'postgres://scada_admin:Rds%40Pass%232026@scada-prod.c123456789.us-east-1.rds.amazonaws.com:5432/scada_runtime?sslmode=verify-full&application_name=scada-aws-prod',
      },
    });
    assert.equal(cfg.host, 'scada-prod.c123456789.us-east-1.rds.amazonaws.com');
    assert.equal(cfg.port, 5432);
    assert.equal(cfg.user, 'scada_admin');
    assert.equal(cfg.password, 'Rds@Pass#2026');
    assert.equal(cfg.database, 'scada_runtime');
    assert.deepEqual(cfg.ssl, { rejectUnauthorized: true });
    assert.equal(cfg.applicationName, 'scada-aws-prod');
  });

  // 3. Azure Database for PostgreSQL Flexible Server with encoded username & password
  await test('Azure Flexible Server DATABASE_URL decodes percent-encoded username and password', () => {
    const cfg = resolvePgConfig({
      env: {
        DATABASE_URL:
          'postgresql://scadaadmin%40pgflex:Az%23Secret%402026@scada-flex.postgres.database.azure.com:5432/scada_azure?sslmode=require',
      },
    });
    assert.equal(cfg.host, 'scada-flex.postgres.database.azure.com');
    assert.equal(cfg.port, 5432);
    assert.equal(cfg.user, 'scadaadmin@pgflex');
    assert.equal(cfg.password, 'Az#Secret@2026');
    assert.equal(cfg.database, 'scada_azure');
    assert.deepEqual(cfg.ssl, { rejectUnauthorized: true });
  });

  // 4. VPS / Remote DATABASE_URL omitting sslmode -> fail-secure strict TLS
  await test('Remote VPS DATABASE_URL omitting sslmode defaults to { rejectUnauthorized: true }', () => {
    const cfg = resolvePgConfig({
      env: {
        DATABASE_URL: 'postgresql://ngx_vps:Vps%40Key%231@203.0.113.55:5433/scada_vps',
      },
    });
    assert.equal(cfg.host, '203.0.113.55');
    assert.equal(cfg.port, 5433);
    assert.equal(cfg.user, 'ngx_vps');
    assert.equal(cfg.password, 'Vps@Key#1');
    assert.equal(cfg.database, 'scada_vps');
    assert.deepEqual(cfg.ssl, { rejectUnauthorized: true });
  });

  // 5. Connection URL priority order & field overrides
  await test('Priority order: overrides.connectionString > RUNTIME_PG_URL > DATABASE_URL > PGURL > discrete', () => {
    const envAll = {
      RUNTIME_PG_URL: 'postgresql://rt_user:rt_pass@rt.example.com:5441/rt_db',
      DATABASE_URL: 'postgresql://db_user:db_pass@db.example.com:5442/db_db',
      PGURL: 'postgresql://pg_user:pg_pass@pg.example.com:5443/pg_db',
      PGHOST: 'discrete.example.com',
      PGPORT: '5444',
      PGUSER: 'discrete_user',
      PGPASSWORD: 'discrete_pass',
      PGDATABASE: 'discrete_db',
    };

    const fromOverrideUrl = resolvePgConfig({
      connectionString: 'postgresql://ovr_user:ovr_pass@ovr.example.com/ovr_db',
      env: envAll,
    });
    assert.equal(fromOverrideUrl.host, 'ovr.example.com');
    assert.equal(fromOverrideUrl.port, 5432); // URL default port, NOT ambient PGPORT=5444
    assert.equal(fromOverrideUrl.user, 'ovr_user');
    assert.equal(fromOverrideUrl.password, 'ovr_pass');
    assert.equal(fromOverrideUrl.database, 'ovr_db');

    const fromRuntimeUrl = resolvePgConfig({ env: envAll });
    assert.equal(fromRuntimeUrl.host, 'rt.example.com');
    assert.equal(fromRuntimeUrl.port, 5441);
    assert.equal(fromRuntimeUrl.database, 'rt_db');

    const { RUNTIME_PG_URL: _dropRt, ...envDbAndPg } = envAll;
    const fromDatabaseUrl = resolvePgConfig({ env: envDbAndPg });
    assert.equal(fromDatabaseUrl.host, 'db.example.com');
    assert.equal(fromDatabaseUrl.port, 5442);
    assert.equal(fromDatabaseUrl.database, 'db_db');

    const { DATABASE_URL: _dropDb, ...envPgOnly } = envDbAndPg;
    const fromPgUrl = resolvePgConfig({ env: envPgOnly });
    assert.equal(fromPgUrl.host, 'pg.example.com');
    assert.equal(fromPgUrl.port, 5443);
    assert.equal(fromPgUrl.database, 'pg_db');

    // Explicit discrete overrides take precedence over parsed URL fields
    const overridden = resolvePgConfig({
      env: envAll,
      host: 'custom.example.com',
      port: 6432,
      user: 'custom_user',
      password: 'custom_password',
      database: 'custom_db',
      ssl: false,
    });
    assert.equal(overridden.host, 'custom.example.com');
    assert.equal(overridden.port, 6432);
    assert.equal(overridden.user, 'custom_user');
    assert.equal(overridden.password, 'custom_password');
    assert.equal(overridden.database, 'custom_db');
    assert.equal(overridden.ssl, false);
  });

  // 6. IEC 62443 strict TLS verification modes & explicit lab opt-outs
  await test('IEC 62443 TLS: require/true/1/on/yes/verify-ca/verify-full enforce rejectUnauthorized:true', () => {
    for (const mode of ['verify-full', 'verify-ca', 'require', 'true', '1', 'on', 'yes']) {
      const cfg = resolvePgConfig({
        env: {
          PGHOST: 'db.remote-scada.net',
          PGDATABASE: 'scada',
          PGSSLMODE: mode,
        },
      });
      assert.deepEqual(cfg.ssl, { rejectUnauthorized: true }, `Expected strict TLS for PGSSLMODE=${mode}`);
    }
  });

  await test('Explicit opt-out: sslmode=no-verify or PG_SSL_REJECT_UNAUTHORIZED=false -> rejectUnauthorized:false', () => {
    const noVerifyUrl = resolvePgConfig({
      env: {
        DATABASE_URL: 'postgresql://lab:secret@10.20.30.40:5432/scada_lab?sslmode=no-verify',
      },
    });
    assert.deepEqual(noVerifyUrl.ssl, { rejectUnauthorized: false });

    const envOptOutRequire = resolvePgConfig({
      env: {
        DATABASE_URL: 'postgresql://lab:secret@10.20.30.40:5432/scada_lab?sslmode=require',
        PG_SSL_REJECT_UNAUTHORIZED: 'false',
      },
    });
    assert.deepEqual(envOptOutRequire.ssl, { rejectUnauthorized: false });

    const envOptOutOmitted = resolvePgConfig({
      env: {
        DATABASE_URL: 'postgresql://lab:secret@10.20.30.40:5432/scada_lab',
        PG_SSL_REJECT_UNAUTHORIZED: 'false',
      },
    });
    assert.deepEqual(envOptOutOmitted.ssl, { rejectUnauthorized: false });

    // sslmode=disable remains false even if PG_SSL_REJECT_UNAUTHORIZED=false
    const disabledSsl = resolvePgConfig({
      env: {
        DATABASE_URL: 'postgresql://lab:secret@10.20.30.40:5432/scada_lab?sslmode=disable',
        PG_SSL_REJECT_UNAUTHORIZED: 'false',
      },
    });
    assert.equal(disabledSsl.ssl, false);

    // verify-full remains strict even if PG_SSL_REJECT_UNAUTHORIZED=false
    const verifyFull = resolvePgConfig({
      env: {
        DATABASE_URL: 'postgresql://lab:secret@10.20.30.40:5432/scada_lab?sslmode=verify-full',
        PG_SSL_REJECT_UNAUTHORIZED: 'false',
      },
    });
    assert.deepEqual(verifyFull.ssl, { rejectUnauthorized: true });
  });

  // 7. Loopback detection & local dev ergonomics
  await test('Loopback hosts without sslmode default to ssl: false', () => {
    assert.equal(isLoopbackHost('localhost'), true);
    assert.equal(isLoopbackHost('LOCALHOST'), true);
    assert.equal(isLoopbackHost('127.0.0.1'), true);
    assert.equal(isLoopbackHost('::1'), true);
    assert.equal(isLoopbackHost('[::1]'), true);
    assert.equal(isLoopbackHost('::ffff:127.0.0.1'), true);
    assert.equal(isLoopbackHost('ep-cool.neon.tech'), false);
    assert.equal(isLoopbackHost('10.0.0.10'), false);

    const localIp = resolvePgConfig({
      env: { DATABASE_URL: 'postgresql://postgres:12345@127.0.0.1:5432/scada_local' },
    });
    assert.equal(localIp.host, '127.0.0.1');
    assert.equal(localIp.ssl, false);

    const localName = resolvePgConfig({
      env: { DATABASE_URL: 'postgresql://postgres:12345@localhost/scada_local' },
    });
    assert.equal(localName.host, 'localhost');
    assert.equal(localName.ssl, false);

    const localIpv6 = resolvePgConfig({
      env: { DATABASE_URL: 'postgresql://postgres:12345@[::1]:5432/scada_local' },
    });
    assert.equal(localIpv6.host, '::1');
    assert.equal(localIpv6.ssl, false);

    const localMapped = resolvePgConfig({
      env: { DATABASE_URL: 'postgresql://postgres:12345@[::ffff:127.0.0.1]:5432/scada_local' },
    });
    assert.equal(localMapped.ssl, false);
  });

  // 8. Discrete PGHOST/PGDATABASE & DB_* fallback compatibility + Fail-secure remote TLS
  await test('Discrete PGHOST/PGDATABASE and DB_* fallbacks remain backward-compatible and fail-secure for remote hosts', () => {
    const pgDiscrete = resolvePgConfig({
      env: {
        PGHOST: '127.0.0.1',
        PGPORT: '5439',
        PGUSER: 'scada_local',
        PGPASSWORD: 'local_secret',
        PGDATABASE: 'scada_onprem',
      },
    });
    assert.equal(pgDiscrete.host, '127.0.0.1');
    assert.equal(pgDiscrete.port, 5439);
    assert.equal(pgDiscrete.user, 'scada_local');
    assert.equal(pgDiscrete.password, 'local_secret');
    assert.equal(pgDiscrete.database, 'scada_onprem');
    assert.equal(pgDiscrete.ssl, false);

    // MED-2 regression: discrete remote PGHOST/DB_HOST omitting PGSSLMODE MUST fail-secure with strict TLS
    const remoteDiscretePg = resolvePgConfig({
      env: {
        PGHOST: 'my-rds.amazonaws.com',
        PGDATABASE: 'scada',
      },
    });
    assert.equal(remoteDiscretePg.host, 'my-rds.amazonaws.com');
    assert.deepEqual(remoteDiscretePg.ssl, { rejectUnauthorized: true });

    const remoteDiscreteDb = resolvePgConfig({
      env: {
        DB_HOST: 'scada-pg.internal.plant',
        DB_NAME: 'scada_runtime',
      },
    });
    assert.equal(remoteDiscreteDb.host, 'scada-pg.internal.plant');
    assert.deepEqual(remoteDiscreteDb.ssl, { rejectUnauthorized: true });

    // Explicit PGSSLMODE=disable overrides fail-secure remote default to false
    const remoteDiscreteDisabled = resolvePgConfig({
      env: {
        PGHOST: 'my-rds.amazonaws.com',
        PGDATABASE: 'scada',
        PGSSLMODE: 'disable',
      },
    });
    assert.equal(remoteDiscreteDisabled.ssl, false);

    const dbFallback = resolvePgConfig({
      env: {
        DB_HOST: '127.0.0.1',
        DB_PORT: '5438',
        DB_USER: 'legacy_user',
        DB_PASSWORD: 'legacy_password',
        DB_NAME: 'legacy_db',
      },
    });
    assert.equal(dbFallback.host, '127.0.0.1');
    assert.equal(dbFallback.port, 5438);
    assert.equal(dbFallback.user, 'legacy_user');
    assert.equal(dbFallback.password, 'legacy_password');
    assert.equal(dbFallback.database, 'legacy_db');
    assert.equal(dbFallback.ssl, false);
  });

  // 9. Protocol rejection, malformed URLs, and ZERO credential leakage
  await test('Rejects non-postgres protocols and malformed URLs without leaking secrets', () => {
    const secret = 'UltraSecretP@ss#987';
    const encodedSecret = encodeURIComponent(secret);

    assert.throws(
      () => resolvePgConfig({ connectionString: `mysql://admin:${encodedSecret}@db.example.com:3306/app` }),
      (err) => {
        assert.ok(err instanceof RangeError);
        assert.match(err.message, /Unsupported PostgreSQL connection URL protocol/);
        assert.ok(!err.message.includes(secret));
        assert.ok(!err.message.includes(encodedSecret));
        return true;
      },
    );

    assert.throws(
      () => resolvePgConfig({ connectionString: `postgresql://admin:${encodedSecret}@bad host:99999/app` }),
      (err) => {
        assert.ok(err instanceof RangeError);
        assert.match(err.message, /Invalid PostgreSQL connection URL format/);
        assert.ok(!err.message.includes(secret));
        assert.ok(!err.message.includes(encodedSecret));
        return true;
      },
    );

    assert.throws(
      () => resolvePgConfig({ connectionString: `not-a-url-${secret}` }),
      (err) => {
        assert.ok(err instanceof RangeError);
        assert.match(err.message, /Invalid PostgreSQL connection URL format/);
        assert.ok(!err.message.includes(secret));
        return true;
      },
    );

    assert.throws(
      () => resolvePgConfig({ connectionString: 'postgresql://admin:bad%ZZSecret@db.example.com/app' }),
      (err) => {
        assert.ok(err instanceof RangeError);
        assert.ok(!err.message.includes('bad%ZZSecret'));
        return true;
      },
    );
  });

  // 10. redactSecret & createPgPool configSummary/getConfigSummary redaction
  await test('redactSecret and pool configSummary/getConfigSummary never leak passwords or URLs', async () => {
    const rawPass = 'TopSecret@2026#SCADA';
    const rawUrl = `postgresql://scada_ops:${encodeURIComponent(rawPass)}@ep-secure.neon.tech:5432/scada_prod?sslmode=require`;

    const redactedMsg = redactSecret(
      `Connection failed for ${rawUrl} (password=${rawPass}, encoded=${encodeURIComponent(rawPass)})`,
      rawPass,
      [rawUrl],
    );
    assert.ok(!redactedMsg.includes(rawPass), 'Raw password leaked in redactSecret');
    assert.ok(!redactedMsg.includes(encodeURIComponent(rawPass)), 'Encoded password leaked in redactSecret');
    assert.ok(!redactedMsg.includes(rawUrl), 'Raw connectionString leaked in redactSecret');
    assert.ok(redactedMsg.includes('[REDACTED]'));

    const pool = createPgPool({ connectionString: rawUrl });
    try {
      const summaryA = pool.configSummary();
      const summaryB = pool.getConfigSummary();
      assert.deepEqual(summaryA, summaryB);
      assert.equal(summaryA.host, 'ep-secure.neon.tech');
      assert.equal(summaryA.database, 'scada_prod');
      assert.equal(summaryA.password, '[REDACTED]');
      assert.equal(summaryA.ssl, true);
      assert.equal(summaryA.sslRejectUnauthorized, true);

      const serialized = JSON.stringify(summaryA);
      assert.ok(!serialized.includes(rawPass));
      assert.ok(!serialized.includes(encodeURIComponent(rawPass)));
      assert.ok(!serialized.includes(rawUrl));
    } finally {
      await pool.close();
    }
  });

  console.log('PASS: Universal PostgreSQL Adapter & IEC 62443 TLS Verification 100% PASSED!');
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
