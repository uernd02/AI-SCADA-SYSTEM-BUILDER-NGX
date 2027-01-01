// PostgreSQL 16 repository for core_devices and transport endpoint tables:
//   core_device_tcp_endpoints, core_device_serial_endpoints, core_device_broker_endpoints.
// 100% parameterized SQL ($1, $2, ...) — zero value interpolation.

import { randomUUID } from 'node:crypto';

const runInTx = (db, fn) => (typeof db.withTx === 'function' ? db.withTx(fn) : fn(db));

function pickEndpointInput(transportKind, input) {
  if (!input || typeof input !== 'object') return null;
  if (input.endpoint !== undefined) return input.endpoint;
  if (transportKind === 'tcp') return input.tcpEndpoint ?? input.tcp_endpoint ?? null;
  if (transportKind === 'serial') return input.serialEndpoint ?? input.serial_endpoint ?? null;
  if (transportKind === 'broker') return input.brokerEndpoint ?? input.broker_endpoint ?? null;
  return null;
}

function mapDeviceWithEndpointRow(row) {
  if (!row) return null;
  const transportKind = String(row.transport_kind);
  let endpoint = null;

  if (transportKind === 'tcp' && row.tcp_host !== null && row.tcp_host !== undefined) {
    endpoint = {
      deviceId: String(row.id),
      host: String(row.tcp_host),
      port: Number(row.tcp_port),
      unitId: row.tcp_unit_id !== null && row.tcp_unit_id !== undefined ? Number(row.tcp_unit_id) : null,
      timeoutMs: Number(row.tcp_timeout_ms),
      retries: Number(row.tcp_retries),
      backoffMs: Number(row.tcp_backoff_ms),
    };
  } else if (transportKind === 'serial' && row.serial_com_port !== null && row.serial_com_port !== undefined) {
    endpoint = {
      deviceId: String(row.id),
      comPort: String(row.serial_com_port),
      baudRate: Number(row.serial_baud_rate),
      dataBits: Number(row.serial_data_bits),
      parity: String(row.serial_parity),
      stopBits: Number(row.serial_stop_bits),
      slaveId: Number(row.serial_slave_id),
      interRequestGapMs: Number(row.serial_inter_request_gap_ms),
    };
  } else if (transportKind === 'broker' && row.broker_endpoint_url !== null && row.broker_endpoint_url !== undefined) {
    endpoint = {
      deviceId: String(row.id),
      endpointUrl: String(row.broker_endpoint_url),
      authMode: String(row.broker_auth_mode),
      clientId: row.broker_client_id !== null && row.broker_client_id !== undefined ? String(row.broker_client_id) : null,
      transportOptionsJson:
        row.broker_transport_options_json && typeof row.broker_transport_options_json === 'object'
          ? row.broker_transport_options_json
          : {},
    };
  }

  return {
    id: String(row.id),
    projectId: String(row.project_id),
    assetNodeId: row.asset_node_id !== null && row.asset_node_id !== undefined ? String(row.asset_node_id) : null,
    deviceKey: String(row.device_key),
    displayName: String(row.display_name),
    deviceType: row.device_type !== null && row.device_type !== undefined ? String(row.device_type) : null,
    brand: row.brand !== null && row.brand !== undefined ? String(row.brand) : null,
    model: row.model !== null && row.model !== undefined ? String(row.model) : null,
    protocolCode: String(row.protocol_code),
    transportKind,
    enabled: Boolean(row.enabled),
    configStatus: String(row.config_status),
    revision: Number(row.revision),
    deletedAtMs: row.deleted_at_ms !== null && row.deleted_at_ms !== undefined ? Number(row.deleted_at_ms) : null,
    updatedAtMs: Number(row.updated_at_ms),
    endpoint,
  };
}

const SELECT_DEVICE_WITH_ENDPOINTS = `
  SELECT
    d.*,
    t.host AS tcp_host,
    t.port AS tcp_port,
    t.unit_id AS tcp_unit_id,
    t.timeout_ms AS tcp_timeout_ms,
    t.retries AS tcp_retries,
    t.backoff_ms AS tcp_backoff_ms,
    s.com_port AS serial_com_port,
    s.baud_rate AS serial_baud_rate,
    s.data_bits AS serial_data_bits,
    s.parity AS serial_parity,
    s.stop_bits AS serial_stop_bits,
    s.slave_id AS serial_slave_id,
    s.inter_request_gap_ms AS serial_inter_request_gap_ms,
    b.endpoint_url AS broker_endpoint_url,
    b.auth_mode AS broker_auth_mode,
    b.client_id AS broker_client_id,
    b.transport_options_json AS broker_transport_options_json
  FROM core_devices d
  LEFT JOIN core_device_tcp_endpoints t ON t.device_id = d.id
  LEFT JOIN core_device_serial_endpoints s ON s.device_id = d.id
  LEFT JOIN core_device_broker_endpoints b ON b.device_id = d.id
`;

async function upsertEndpointRow(tx, deviceId, transportKind, endpoint) {
  if (!endpoint || transportKind === 'native') return;

  if (transportKind === 'tcp') {
    const host = String(endpoint.host ?? '').trim();
    const port = Number(endpoint.port);
    const rawUnitId = endpoint.unitId !== undefined ? endpoint.unitId : endpoint.unit_id;
    const unitId = rawUnitId === null || rawUnitId === undefined ? null : Number(rawUnitId);
    const timeoutMs = Number(endpoint.timeoutMs ?? endpoint.timeout_ms ?? 2000);
    const retries = Number(endpoint.retries ?? 2);
    const backoffMs = Number(endpoint.backoffMs ?? endpoint.backoff_ms ?? 250);

    await tx.query(
      `
      INSERT INTO core_device_tcp_endpoints (
        device_id, host, port, unit_id, timeout_ms, retries, backoff_ms
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (device_id) DO UPDATE SET
        host = EXCLUDED.host,
        port = EXCLUDED.port,
        unit_id = EXCLUDED.unit_id,
        timeout_ms = EXCLUDED.timeout_ms,
        retries = EXCLUDED.retries,
        backoff_ms = EXCLUDED.backoff_ms
      `,
      [deviceId, host, port, unitId, timeoutMs, retries, backoffMs],
    );
    return;
  }

  if (transportKind === 'serial') {
    const comPort = String(endpoint.comPort ?? endpoint.com_port ?? '').trim();
    const baudRate = Number(endpoint.baudRate ?? endpoint.baud_rate);
    const dataBits = Number(endpoint.dataBits ?? endpoint.data_bits ?? 8);
    const parity = String(endpoint.parity ?? 'none').trim();
    const stopBits = Number(endpoint.stopBits ?? endpoint.stop_bits ?? 1);
    const slaveId = Number(endpoint.slaveId ?? endpoint.slave_id);
    const interRequestGapMs = Number(endpoint.interRequestGapMs ?? endpoint.inter_request_gap_ms ?? 20);

    await tx.query(
      `
      INSERT INTO core_device_serial_endpoints (
        device_id, com_port, baud_rate, data_bits, parity, stop_bits, slave_id, inter_request_gap_ms
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (device_id) DO UPDATE SET
        com_port = EXCLUDED.com_port,
        baud_rate = EXCLUDED.baud_rate,
        data_bits = EXCLUDED.data_bits,
        parity = EXCLUDED.parity,
        stop_bits = EXCLUDED.stop_bits,
        slave_id = EXCLUDED.slave_id,
        inter_request_gap_ms = EXCLUDED.inter_request_gap_ms
      `,
      [deviceId, comPort, baudRate, dataBits, parity, stopBits, slaveId, interRequestGapMs],
    );
    return;
  }

  if (transportKind === 'broker') {
    const endpointUrl = String(endpoint.endpointUrl ?? endpoint.endpoint_url ?? '').trim();
    const authMode = String(endpoint.authMode ?? endpoint.auth_mode ?? 'anonymous').trim();
    const rawClientId = endpoint.clientId !== undefined ? endpoint.clientId : endpoint.client_id;
    const clientId = rawClientId === null || rawClientId === undefined ? null : String(rawClientId);
    const rawOpts = endpoint.transportOptionsJson ?? endpoint.transport_options_json ?? {};
    const transportOptionsJson = JSON.stringify(
      rawOpts && typeof rawOpts === 'object' ? rawOpts : {},
    );

    await tx.query(
      `
      INSERT INTO core_device_broker_endpoints (
        device_id, endpoint_url, auth_mode, client_id, transport_options_json
      ) VALUES ($1, $2, $3, $4, $5::jsonb)
      ON CONFLICT (device_id) DO UPDATE SET
        endpoint_url = EXCLUDED.endpoint_url,
        auth_mode = EXCLUDED.auth_mode,
        client_id = EXCLUDED.client_id,
        transport_options_json = EXCLUDED.transport_options_json
      `,
      [deviceId, endpointUrl, authMode, clientId, transportOptionsJson],
    );
  }
}

async function clearOtherEndpoints(tx, deviceId, keepTransportKind) {
  if (keepTransportKind !== 'tcp') {
    await tx.query(`DELETE FROM core_device_tcp_endpoints WHERE device_id = $1`, [deviceId]);
  }
  if (keepTransportKind !== 'serial') {
    await tx.query(`DELETE FROM core_device_serial_endpoints WHERE device_id = $1`, [deviceId]);
  }
  if (keepTransportKind !== 'broker') {
    await tx.query(`DELETE FROM core_device_broker_endpoints WHERE device_id = $1`, [deviceId]);
  }
}

/**
 * Create Core Device & Transport Endpoint repository.
 *
 * @param {{ query: Function, withTx?: Function }} db
 */
export function createDeviceRepo(db) {
  if (!db || typeof db.query !== 'function') {
    throw new Error('createDeviceRepo requires a pgPool adapter with query().');
  }

  async function fetchDevice(runner, projectId, deviceId) {
    if (projectId) {
      const res = await runner.query(
        `${SELECT_DEVICE_WITH_ENDPOINTS} WHERE d.project_id = $1 AND d.id = $2`,
        [String(projectId), String(deviceId)],
      );
      return mapDeviceWithEndpointRow(res.rows[0]);
    }
    const res = await runner.query(
      `${SELECT_DEVICE_WITH_ENDPOINTS} WHERE d.id = $1`,
      [String(deviceId)],
    );
    return mapDeviceWithEndpointRow(res.rows[0]);
  }

  async function createDeviceWithEndpoint(input) {
    if (!input || typeof input !== 'object') {
      throw new Error('createDeviceWithEndpoint requires a device payload object.');
    }

    const id = input.id ? String(input.id).trim() : randomUUID();
    const projectId = String(input.projectId ?? input.project_id ?? '').trim();
    const rawAssetNodeId = input.assetNodeId !== undefined ? input.assetNodeId : input.asset_node_id;
    const assetNodeId = rawAssetNodeId ? String(rawAssetNodeId).trim() : null;
    const deviceKey = String(input.deviceKey ?? input.device_key ?? '').trim();
    const displayName = String(input.displayName ?? input.display_name ?? '').trim();
    const rawDeviceType = input.deviceType !== undefined ? input.deviceType : input.device_type;
    const deviceType = rawDeviceType === null || rawDeviceType === undefined ? null : String(rawDeviceType);
    const brand = input.brand === null || input.brand === undefined ? null : String(input.brand);
    const model = input.model === null || input.model === undefined ? null : String(input.model);
    const protocolCode = String(input.protocolCode ?? input.protocol_code ?? '').trim();
    const transportKind = String(input.transportKind ?? input.transport_kind ?? '').trim();
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : true;
    const configStatus = String(input.configStatus ?? input.config_status ?? 'incomplete').trim();
    const revision = Number(input.revision ?? 1);
    const updatedAtMs = Number(input.updatedAtMs ?? input.updated_at_ms ?? Date.now());
    const endpoint = pickEndpointInput(transportKind, input);

    if (!projectId) throw new Error('createDeviceWithEndpoint requires projectId.');
    if (!deviceKey) throw new Error('createDeviceWithEndpoint requires deviceKey.');
    if (!displayName) throw new Error('createDeviceWithEndpoint requires displayName.');
    if (!protocolCode) throw new Error('createDeviceWithEndpoint requires protocolCode.');
    if (!transportKind) throw new Error('createDeviceWithEndpoint requires transportKind.');

    return runInTx(db, async (tx) => {
      await tx.query(
        `
        INSERT INTO core_devices (
          id, project_id, asset_node_id, device_key, display_name,
          device_type, brand, model, protocol_code, transport_kind,
          enabled, config_status, revision, updated_at_ms
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
        `,
        [
          id,
          projectId,
          assetNodeId,
          deviceKey,
          displayName,
          deviceType,
          brand,
          model,
          protocolCode,
          transportKind,
          enabled,
          configStatus,
          revision,
          updatedAtMs,
        ],
      );

      if (endpoint) {
        await upsertEndpointRow(tx, id, transportKind, endpoint);
      }

      return fetchDevice(tx, projectId, id);
    });
  }

  async function updateDeviceWithEndpoint(projectIdOrDeviceId, deviceIdOrPatch, maybePatch) {
    let projectId;
    let deviceId;
    let patch;

    if (typeof deviceIdOrPatch === 'object' && deviceIdOrPatch !== null && maybePatch === undefined) {
      deviceId = String(projectIdOrDeviceId ?? '').trim();
      patch = deviceIdOrPatch;
      projectId = patch.projectId ?? patch.project_id ?? null;
    } else {
      projectId = projectIdOrDeviceId ? String(projectIdOrDeviceId).trim() : null;
      deviceId = String(deviceIdOrPatch ?? '').trim();
      patch = maybePatch || {};
    }

    if (!deviceId) {
      throw new Error('updateDeviceWithEndpoint requires deviceId.');
    }

    return runInTx(db, async (tx) => {
      const existingRes = projectId
        ? await tx.query(
            `SELECT * FROM core_devices WHERE project_id = $1 AND id = $2 AND deleted_at_ms IS NULL FOR UPDATE`,
            [projectId, deviceId],
          )
        : await tx.query(
            `SELECT * FROM core_devices WHERE id = $1 AND deleted_at_ms IS NULL FOR UPDATE`,
            [deviceId],
          );

      const existing = existingRes.rows[0];
      if (!existing) return null;

      const resolvedProjectId = String(existing.project_id);
      const rawAssetNodeId = patch.assetNodeId !== undefined ? patch.assetNodeId : patch.asset_node_id;
      const assetNodeId =
        rawAssetNodeId !== undefined ? (rawAssetNodeId ? String(rawAssetNodeId) : null) : existing.asset_node_id;
      const deviceKey =
        (patch.deviceKey ?? patch.device_key) !== undefined
          ? String(patch.deviceKey ?? patch.device_key).trim()
          : existing.device_key;
      const displayName =
        (patch.displayName ?? patch.display_name) !== undefined
          ? String(patch.displayName ?? patch.display_name).trim()
          : existing.display_name;
      const rawDeviceType = patch.deviceType !== undefined ? patch.deviceType : patch.device_type;
      const deviceType =
        rawDeviceType !== undefined
          ? (rawDeviceType === null ? null : String(rawDeviceType))
          : existing.device_type;
      const brand =
        patch.brand !== undefined ? (patch.brand === null ? null : String(patch.brand)) : existing.brand;
      const model =
        patch.model !== undefined ? (patch.model === null ? null : String(patch.model)) : existing.model;
      const protocolCode =
        (patch.protocolCode ?? patch.protocol_code) !== undefined
          ? String(patch.protocolCode ?? patch.protocol_code).trim()
          : existing.protocol_code;
      const transportKind =
        (patch.transportKind ?? patch.transport_kind) !== undefined
          ? String(patch.transportKind ?? patch.transport_kind).trim()
          : existing.transport_kind;
      const enabled = patch.enabled !== undefined ? Boolean(patch.enabled) : existing.enabled;
      const configStatus =
        (patch.configStatus ?? patch.config_status) !== undefined
          ? String(patch.configStatus ?? patch.config_status).trim()
          : existing.config_status;
      const updatedAtMs = Number(patch.updatedAtMs ?? patch.updated_at_ms ?? Date.now());

      await tx.query(
        `
        UPDATE core_devices
        SET asset_node_id = $1,
            device_key = $2,
            display_name = $3,
            device_type = $4,
            brand = $5,
            model = $6,
            protocol_code = $7,
            transport_kind = $8,
            enabled = $9,
            config_status = $10,
            revision = revision + 1,
            updated_at_ms = $11
        WHERE project_id = $12 AND id = $13
        `,
        [
          assetNodeId,
          deviceKey,
          displayName,
          deviceType,
          brand,
          model,
          protocolCode,
          transportKind,
          enabled,
          configStatus,
          updatedAtMs,
          resolvedProjectId,
          deviceId,
        ],
      );

      if (transportKind !== existing.transport_kind) {
        await clearOtherEndpoints(tx, deviceId, transportKind);
      }

      const endpoint = pickEndpointInput(transportKind, patch);
      if (endpoint) {
        await upsertEndpointRow(tx, deviceId, transportKind, endpoint);
      }

      return fetchDevice(tx, resolvedProjectId, deviceId);
    });
  }

  async function getDeviceById(projectIdOrDeviceId, maybeDeviceId) {
    if (maybeDeviceId === undefined) {
      if (!projectIdOrDeviceId) return null;
      return fetchDevice(db, null, projectIdOrDeviceId);
    }
    if (!projectIdOrDeviceId || !maybeDeviceId) return null;
    return fetchDevice(db, projectIdOrDeviceId, maybeDeviceId);
  }

  async function listDevices(projectId, options = {}) {
    const pid = String(projectId ?? '').trim();
    if (!pid) return [];

    const params = [pid];
    const where = ['d.project_id = $1'];

    if (!options.includeDeleted) {
      where.push('d.deleted_at_ms IS NULL');
    }
    if (options.assetNodeId !== undefined) {
      if (options.assetNodeId === null) {
        where.push('d.asset_node_id IS NULL');
      } else {
        params.push(String(options.assetNodeId));
        where.push(`d.asset_node_id = $${params.length}`);
      }
    }
    if (options.protocolCode) {
      params.push(String(options.protocolCode));
      where.push(`d.protocol_code = $${params.length}`);
    }
    if (options.transportKind) {
      params.push(String(options.transportKind));
      where.push(`d.transport_kind = $${params.length}`);
    }
    if (options.enabled !== undefined) {
      params.push(Boolean(options.enabled));
      where.push(`d.enabled = $${params.length}`);
    }
    if (options.configStatus) {
      params.push(String(options.configStatus));
      where.push(`d.config_status = $${params.length}`);
    }

    const res = await db.query(
      `
      ${SELECT_DEVICE_WITH_ENDPOINTS}
      WHERE ${where.join(' AND ')}
      ORDER BY d.display_name ASC, d.device_key ASC
      `,
      params,
    );
    return res.rows.map(mapDeviceWithEndpointRow);
  }

  async function softDeleteDevice(projectId, deviceId, deletedAtMs = Date.now()) {
    const pid = String(projectId ?? '').trim();
    const did = String(deviceId ?? '').trim();
    if (!pid || !did) return null;

    const ts = Number(deletedAtMs);
    const res = await db.query(
      `
      UPDATE core_devices
      SET deleted_at_ms = $3,
          updated_at_ms = $3,
          revision = revision + 1
      WHERE project_id = $1 AND id = $2 AND deleted_at_ms IS NULL
      RETURNING id
      `,
      [pid, did, ts],
    );
    if (res.rows.length === 0) return null;
    return fetchDevice(db, pid, did);
  }

  return {
    createDeviceWithEndpoint,
    updateDeviceWithEndpoint,
    getDeviceById,
    listDevices,
    softDeleteDevice,
  };
}
