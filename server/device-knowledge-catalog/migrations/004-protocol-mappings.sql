-- Native catalog metadata stays independent of hardware drivers.
CREATE TABLE device_catalog.protocol_import_schemas (
 protocol_id bigint NOT NULL REFERENCES device_catalog.protocols(id),
 device_protocol_support_id bigint REFERENCES device_catalog.device_protocol_support(id),
 version integer NOT NULL CHECK (version > 0),
 schema_definition jsonb NOT NULL CHECK (jsonb_typeof(schema_definition) = 'object')
);
CREATE UNIQUE INDEX protocol_import_default_version ON device_catalog.protocol_import_schemas
 (protocol_id, version) WHERE device_protocol_support_id IS NULL;
CREATE UNIQUE INDEX protocol_import_support_version ON device_catalog.protocol_import_schemas
 (device_protocol_support_id, version) WHERE device_protocol_support_id IS NOT NULL;
CREATE FUNCTION device_catalog.validate_import_schema_support() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM device_catalog.device_protocol_support
  WHERE id=NEW.device_protocol_support_id AND protocol_id=NEW.protocol_id FOR SHARE)
 THEN RAISE EXCEPTION 'Schema support must belong to the selected protocol' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER validate_import_schema_support BEFORE INSERT OR UPDATE ON device_catalog.protocol_import_schemas
 FOR EACH ROW WHEN (NEW.device_protocol_support_id IS NOT NULL)
 EXECUTE FUNCTION device_catalog.validate_import_schema_support();
ALTER TABLE device_catalog.device_model_profiles
 ADD COLUMN mapping_schema jsonb CHECK (jsonb_typeof(mapping_schema) = 'object');

CREATE TABLE device_catalog.native_point_mappings (
 protocol_point_mapping_id bigint PRIMARY KEY REFERENCES device_catalog.protocol_point_mappings(id) ON DELETE CASCADE,
 device_model_profile_id bigint NOT NULL REFERENCES device_catalog.device_model_profiles(id),
 display_address text NOT NULL CHECK (length(btrim(display_address)) > 0 AND length(display_address) <= 2048),
 identity_key text NOT NULL CHECK (length(btrim(identity_key)) > 0 AND length(identity_key) <= 2048),
 mapping_fields jsonb NOT NULL CHECK (jsonb_typeof(mapping_fields) = 'object')
);
-- A fixed-width digest keeps composite and multibyte identifiers indexable.
CREATE UNIQUE INDEX native_point_identity_idx ON device_catalog.native_point_mappings
 (device_model_profile_id, md5(identity_key));

CREATE FUNCTION device_catalog.set_native_mapping_profile() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 SELECT p.device_model_profile_id INTO STRICT NEW.device_model_profile_id
 FROM device_catalog.protocol_point_mappings g
 JOIN device_catalog.device_profile_points p ON p.id=g.device_profile_point_id
 JOIN device_catalog.device_model_profiles f ON f.id=p.device_model_profile_id
 JOIN device_catalog.device_protocol_support s ON s.id=f.device_protocol_support_id
 JOIN device_catalog.protocols pr ON pr.id=s.protocol_id
 WHERE g.id=NEW.protocol_point_mapping_id AND f.mapping_schema IS NOT NULL
 AND pr.protocol_family IS DISTINCT FROM 'MODBUS';
 RETURN NEW;
END;
$$;
CREATE TRIGGER set_native_mapping_profile BEFORE INSERT OR UPDATE ON device_catalog.native_point_mappings
 FOR EACH ROW EXECUTE FUNCTION device_catalog.set_native_mapping_profile();

-- Keep the legacy type domain for all profiles without a native mapping schema.
ALTER TABLE device_catalog.device_profile_points DROP CONSTRAINT device_profile_points_data_type_check;
ALTER TABLE device_catalog.device_profile_points ADD CONSTRAINT device_profile_points_data_type_check
 CHECK (length(btrim(data_type)) > 0 AND length(data_type) <= 160);
CREATE FUNCTION device_catalog.validate_catalog_point_type() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.data_type NOT IN ('BOOL','UINT16','INT16','UINT32','INT32','FLOAT32','UINT64','INT64','FLOAT64')
 AND NOT EXISTS (
  SELECT 1 FROM device_catalog.device_model_profiles f
  JOIN device_catalog.device_protocol_support s ON s.id=f.device_protocol_support_id
  JOIN device_catalog.protocols pr ON pr.id=s.protocol_id
  WHERE f.id=NEW.device_model_profile_id AND f.mapping_schema IS NOT NULL AND pr.protocol_family IS DISTINCT FROM 'MODBUS'
 ) THEN RAISE EXCEPTION 'Unsupported point type for this profile' USING ERRCODE='23514';
 END IF;
 IF TG_OP='UPDATE' AND OLD.device_model_profile_id<>NEW.device_model_profile_id AND EXISTS (
  SELECT 1 FROM device_catalog.protocol_point_mappings g JOIN device_catalog.native_point_mappings n
  ON n.protocol_point_mapping_id=g.id WHERE g.device_profile_point_id=NEW.id
 ) THEN RAISE EXCEPTION 'Cannot move a native mapping to another profile' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER validate_catalog_point_type BEFORE INSERT OR UPDATE OF data_type,device_model_profile_id
 ON device_catalog.device_profile_points FOR EACH ROW EXECUTE FUNCTION device_catalog.validate_catalog_point_type();

-- Native CSV references may cite any exact source column.
CREATE OR REPLACE FUNCTION device_catalog.validate_knowledge_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actual record; profile record; item jsonb; original jsonb;
BEGIN
 SELECT * INTO actual FROM device_catalog.device_profile_sources WHERE id=NEW.id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 SELECT * INTO profile FROM device_catalog.device_model_profiles WHERE id=actual.device_model_profile_id;
 IF profile.source_sha256 IS NOT NULL AND (actual.evidence_sha256<>profile.source_sha256 OR actual.evidence_filename IS DISTINCT FROM profile.source_file) THEN RAISE EXCEPTION 'Reference evidence does not match profile source provenance' USING ERRCODE='23514'; END IF;
 FOR item IN SELECT * FROM jsonb_array_elements(actual.evidence) LOOP
  SELECT source_record INTO original FROM device_catalog.device_profile_points WHERE device_model_profile_id=actual.device_model_profile_id AND source_row_number=(item->>'row')::integer;
  IF (profile.mapping_schema IS NULL AND coalesce(item->>'field','') NOT IN ('notes','name','register_name')) OR coalesce(item->>'text','')='' OR original IS NULL OR position(item->>'text' IN coalesce(original->>(item->>'field'),''))=0 THEN RAISE EXCEPTION 'Reference evidence is absent from the original source' USING ERRCODE='23514'; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM device_catalog.device_point_value_definitions v JOIN device_catalog.device_profile_points p ON p.id=v.device_profile_point_id WHERE v.source_id=actual.id AND p.device_model_profile_id<>actual.device_model_profile_id) OR
    EXISTS(SELECT 1 FROM device_catalog.device_profile_commands c WHERE c.source_id=actual.id AND c.device_model_profile_id<>actual.device_model_profile_id) OR
    EXISTS(SELECT 1 FROM device_catalog.device_profile_command_steps x JOIN device_catalog.device_profile_commands c ON c.id=x.device_profile_command_id WHERE x.source_id=actual.id AND c.device_model_profile_id<>actual.device_model_profile_id) THEN
  RAISE EXCEPTION 'Reference update conflicts with existing knowledge profiles' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
