-- Version 2: profiles, points, generic mappings, Modbus extension, persistent defaults.
-- Applied only by the guarded catalog runner after verifying migration 001.
CREATE TABLE device_catalog.device_model_profiles (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 device_protocol_support_id bigint NOT NULL REFERENCES device_catalog.device_protocol_support(id),
 profile_code text NOT NULL CHECK (profile_code ~ '^[A-Z][A-Z0-9_]*$'),
 version integer NOT NULL CHECK (version > 0),
 name text NOT NULL CHECK (length(btrim(name)) > 0),
 verification_status text NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified','verified','retired')),
 hardware_writes_enabled boolean NOT NULL DEFAULT false CHECK (hardware_writes_enabled = false),
 source_file text, source_sha256 text CHECK (source_sha256 ~ '^[a-f0-9]{64}$'),
 source_row_count integer CHECK (source_row_count > 0),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (device_protocol_support_id, profile_code, version)
);
CREATE TABLE device_catalog.device_profile_points (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 device_model_profile_id bigint NOT NULL REFERENCES device_catalog.device_model_profiles(id),
 point_code text NOT NULL CHECK (point_code ~ '^[A-Z][A-Z0-9_]*$'),
 name text NOT NULL CHECK (length(btrim(name)) > 0),
 data_type text NOT NULL CHECK (data_type IN ('BOOL','UINT16','INT16','UINT32','INT32','FLOAT32','UINT64','INT64','FLOAT64')),
 unit text,
 scale numeric NOT NULL CHECK (scale > 0 AND scale < 'Infinity'::numeric),
 value_offset numeric CHECK (value_offset > '-Infinity'::numeric AND value_offset < 'Infinity'::numeric),
 scaling_status text NOT NULL CHECK (scaling_status IN ('source_defined','parameter_dependent','unconfirmed')),
 review_issues text[] NOT NULL DEFAULT '{}',
 source_row_number integer CHECK (source_row_number > 0),
 source_record jsonb CHECK (jsonb_typeof(source_record) = 'object'),
 notes text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (device_model_profile_id, point_code),
 UNIQUE (device_model_profile_id, source_row_number)
);
CREATE TABLE device_catalog.protocol_point_mappings (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 device_profile_point_id bigint NOT NULL UNIQUE REFERENCES device_catalog.device_profile_points(id),
 read_allowed boolean NOT NULL, write_allowed boolean NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK (read_allowed OR write_allowed)
);
CREATE TABLE device_catalog.modbus_point_mappings (
 protocol_point_mapping_id bigint PRIMARY KEY REFERENCES device_catalog.protocol_point_mappings(id),
 memory_area text NOT NULL CHECK (memory_area IN ('coil','discrete_input','holding_register','input_register')),
 wire_address integer NOT NULL CHECK (wire_address BETWEEN 0 AND 65535),
 original_address text NOT NULL CHECK (length(original_address) > 0),
 original_address_format text NOT NULL CHECK (length(original_address_format) > 0),
 original_addressing text NOT NULL CHECK (length(original_addressing) > 0),
 address_format text NOT NULL CHECK (address_format IN ('hex','decimal')),
 address_convention text NOT NULL CHECK (address_convention IN ('zero_based','one_based','reference_number')),
 read_function_code smallint, write_function_code smallint,
 register_count smallint NOT NULL CHECK (register_count BETWEEN 1 AND 2000),
 word_order text CHECK (word_order IN ('BE','LE','BE_SWAP','LE_SWAP')),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK (wire_address + register_count <= 65536),
 CHECK (read_function_code IS NOT NULL OR write_function_code IS NOT NULL),
 CHECK (read_function_code IS NULL OR
  (memory_area='coil' AND read_function_code=1) OR
  (memory_area='discrete_input' AND read_function_code=2) OR
  (memory_area='holding_register' AND read_function_code=3) OR
  (memory_area='input_register' AND read_function_code=4)),
 CHECK (write_function_code IS NULL OR
  (memory_area='coil' AND write_function_code IN (5,15)) OR
  (memory_area='holding_register' AND write_function_code IN (6,16)))
);
CREATE TABLE device_catalog.device_profile_point_defaults (
 device_profile_point_id bigint PRIMARY KEY REFERENCES device_catalog.device_profile_points(id),
 enabled_default boolean NOT NULL,
 polling_ms integer NOT NULL CHECK (polling_ms > 0),
 write_min numeric CHECK (write_min > '-Infinity'::numeric AND write_min < 'Infinity'::numeric),
 write_max numeric CHECK (write_max > '-Infinity'::numeric AND write_max < 'Infinity'::numeric),
 confirmation_required boolean NOT NULL DEFAULT true,
 safe_test boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK (write_min IS NULL OR write_max IS NULL OR write_min <= write_max)
);
CREATE INDEX modbus_point_mappings_address_idx ON device_catalog.modbus_point_mappings(memory_area,wire_address);

-- Validate cross-table type/access semantics without duplicating profile or protocol IDs.
-- Deferred checks permit coherent edits to related rows in one explicit transaction.
CREATE FUNCTION device_catalog.validate_modbus_point() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE point_id bigint; profile_id bigint; mapping record;
BEGIN
 IF TG_TABLE_NAME='device_profile_points' THEN point_id=NEW.id;
 ELSIF TG_TABLE_NAME='protocol_point_mappings' THEN point_id=NEW.device_profile_point_id;
 ELSE SELECT device_profile_point_id INTO point_id FROM device_catalog.protocol_point_mappings WHERE id=NEW.protocol_point_mapping_id;
 END IF;
 SELECT device_model_profile_id INTO profile_id FROM device_catalog.device_profile_points WHERE id=point_id;
 -- Lock the owning profile before checking address collisions with other writers.
 PERFORM id FROM device_catalog.device_model_profiles WHERE id=profile_id FOR NO KEY UPDATE;
 SELECT p.data_type,g.read_allowed,g.write_allowed,m.*,pr.protocol_family INTO mapping
 FROM device_catalog.device_profile_points p
 JOIN device_catalog.protocol_point_mappings g ON g.device_profile_point_id=p.id
 JOIN device_catalog.modbus_point_mappings m ON m.protocol_point_mapping_id=g.id
 JOIN device_catalog.device_model_profiles f ON f.id=p.device_model_profile_id
 JOIN device_catalog.device_protocol_support s ON s.id=f.device_protocol_support_id
 JOIN device_catalog.protocols pr ON pr.id=s.protocol_id WHERE p.id=point_id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF mapping.protocol_family IS DISTINCT FROM 'MODBUS' THEN RAISE EXCEPTION 'Modbus extension requires a MODBUS-family profile' USING ERRCODE='23514'; END IF;
 IF mapping.read_allowed IS DISTINCT FROM (mapping.read_function_code IS NOT NULL) OR mapping.write_allowed IS DISTINCT FROM (mapping.write_function_code IS NOT NULL) THEN
  RAISE EXCEPTION 'Modbus function codes must match generic access permissions' USING ERRCODE='23514';
 END IF;
 IF (mapping.data_type='BOOL') IS DISTINCT FROM (mapping.memory_area IN ('coil','discrete_input')) OR
  mapping.register_count <> (CASE WHEN mapping.data_type IN ('UINT32','INT32','FLOAT32') THEN 2 WHEN mapping.data_type IN ('UINT64','INT64','FLOAT64') THEN 4 ELSE 1 END) THEN
  RAISE EXCEPTION 'Modbus memory area/register width conflicts with point data type' USING ERRCODE='23514';
 END IF;
 IF EXISTS (
  SELECT 1 FROM device_catalog.modbus_point_mappings other
  JOIN device_catalog.protocol_point_mappings g ON g.id=other.protocol_point_mapping_id
  JOIN device_catalog.device_profile_points p ON p.id=g.device_profile_point_id
  WHERE p.device_model_profile_id=profile_id AND p.id<>point_id
   AND other.memory_area=mapping.memory_area AND other.wire_address=mapping.wire_address
 ) THEN RAISE EXCEPTION 'Duplicate Modbus memory area/wire address in profile' USING ERRCODE='23505'; END IF;
 RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER validate_modbus_point AFTER INSERT OR UPDATE ON device_catalog.device_profile_points DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION device_catalog.validate_modbus_point();
CREATE CONSTRAINT TRIGGER validate_modbus_point AFTER INSERT OR UPDATE ON device_catalog.protocol_point_mappings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION device_catalog.validate_modbus_point();
CREATE CONSTRAINT TRIGGER validate_modbus_point AFTER INSERT OR UPDATE ON device_catalog.modbus_point_mappings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION device_catalog.validate_modbus_point();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.device_model_profiles FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.device_profile_points FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.protocol_point_mappings FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.modbus_point_mappings FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.device_profile_point_defaults FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();
