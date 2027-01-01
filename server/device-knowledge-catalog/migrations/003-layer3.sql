-- Version 3: source-backed catalog knowledge only; no execution engine.
CREATE TABLE device_catalog.device_profile_sources (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 device_model_profile_id bigint NOT NULL REFERENCES device_catalog.device_model_profiles(id),
 source_code text NOT NULL CHECK (source_code ~ '^[A-Z][A-Z0-9_]*$'),
 source_kind text NOT NULL CHECK (source_kind IN ('csv','manual_reference')),
 title text NOT NULL CHECK (length(btrim(title))>0),
 document_identifier text, revision text, pages text, url text,
 evidence_filename text NOT NULL, evidence_sha256 text NOT NULL CHECK (evidence_sha256 ~ '^[a-f0-9]{64}$'),
 evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence)='array' AND jsonb_array_length(evidence)>0),
 verification_status text NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified','verified')),
 notes text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(device_model_profile_id,source_code)
);
CREATE TABLE device_catalog.device_point_value_definitions (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 device_profile_point_id bigint NOT NULL REFERENCES device_catalog.device_profile_points(id),
 definition_code text NOT NULL CHECK (definition_code ~ '^[A-Z][A-Z0-9_]*$'),
 definition_kind text NOT NULL CHECK (definition_kind IN ('exact','bit','field')),
 raw_value numeric(20,0) NOT NULL CHECK (raw_value > '-Infinity'::numeric AND raw_value < 'Infinity'::numeric),
 bit_offset smallint, bit_width smallint,
 meaning text NOT NULL CHECK (length(btrim(meaning))>0),
 source_usage text NOT NULL DEFAULT 'documented' CHECK (source_usage IN ('documented','excluded')),
 source_id bigint NOT NULL REFERENCES device_catalog.device_profile_sources(id),
 source_row_number integer NOT NULL CHECK (source_row_number>0),
 source_field text NOT NULL CHECK (source_field IN ('name','register_name','notes')),
 evidence_text text NOT NULL CHECK (length(evidence_text)>0),
 verification_status text NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified','verified')),
 notes text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(device_profile_point_id,definition_code),
 UNIQUE NULLS NOT DISTINCT(device_profile_point_id,definition_kind,bit_offset,bit_width,raw_value),
 CHECK ((definition_kind='exact' AND bit_offset IS NULL AND bit_width IS NULL) OR
        (definition_kind IN ('bit','field') AND bit_offset IS NOT NULL AND bit_width IS NOT NULL AND bit_offset>=0 AND bit_width BETWEEN 1 AND 64 AND bit_offset+bit_width<=64 AND (definition_kind<>'bit' OR bit_width=1) AND raw_value>=0 AND raw_value<power(2::numeric,bit_width)))
);
CREATE INDEX device_point_values_source_idx ON device_catalog.device_point_value_definitions(source_id);
CREATE TABLE device_catalog.device_profile_commands (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 device_model_profile_id bigint NOT NULL REFERENCES device_catalog.device_model_profiles(id),
 command_code text NOT NULL CHECK (command_code ~ '^[A-Z][A-Z0-9_]*$'),
 name text NOT NULL CHECK (length(btrim(name))>0), description text NOT NULL,
 source_completeness text NOT NULL CHECK (source_completeness IN ('source_described','incomplete')),
 preconditions text[] NOT NULL DEFAULT '{}',
 execution_enabled boolean NOT NULL DEFAULT false CHECK (execution_enabled=false),
 verification_status text NOT NULL DEFAULT 'unverified' CHECK (verification_status IN ('unverified','verified')),
 source_id bigint NOT NULL REFERENCES device_catalog.device_profile_sources(id),
 source_row_number integer NOT NULL CHECK (source_row_number>0),
 source_field text NOT NULL CHECK (source_field IN ('name','register_name','notes')),
 evidence_text text NOT NULL CHECK (length(evidence_text)>0),
 notes text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(device_model_profile_id,command_code)
);
CREATE INDEX device_profile_commands_source_idx ON device_catalog.device_profile_commands(source_id);
CREATE TABLE device_catalog.device_profile_command_steps (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 device_profile_command_id bigint NOT NULL REFERENCES device_catalog.device_profile_commands(id),
 step_number integer NOT NULL CHECK (step_number>0),
 step_kind text NOT NULL CHECK (step_kind IN ('write_value','write_parameter','read_check','review_requirement')),
 device_profile_point_id bigint NOT NULL REFERENCES device_catalog.device_profile_points(id),
 value_definition_id bigint REFERENCES device_catalog.device_point_value_definitions(id),
 parameter_name text CHECK (parameter_name ~ '^[a-z][a-z0-9_]*$'),
 value_domain text CHECK (value_domain IN ('raw','engineering')),
 instruction text NOT NULL CHECK (length(btrim(instruction))>0),
 source_id bigint NOT NULL REFERENCES device_catalog.device_profile_sources(id),
 source_row_number integer NOT NULL CHECK (source_row_number>0),
 source_field text NOT NULL CHECK (source_field IN ('name','register_name','notes')),
 evidence_text text NOT NULL CHECK (length(evidence_text)>0),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(device_profile_command_id,step_number),
 CHECK ((step_kind='write_value' AND value_definition_id IS NOT NULL AND parameter_name IS NULL AND value_domain IS NOT DISTINCT FROM 'raw') OR
        (step_kind='write_parameter' AND value_definition_id IS NULL AND parameter_name IS NOT NULL AND value_domain IS NOT NULL) OR
        (step_kind='read_check' AND parameter_name IS NULL AND value_domain IS NULL) OR
        (step_kind='review_requirement' AND value_definition_id IS NULL AND parameter_name IS NULL AND value_domain IS NULL))
);
CREATE INDEX device_command_steps_point_idx ON device_catalog.device_profile_command_steps(device_profile_point_id);
CREATE INDEX device_command_steps_value_idx ON device_catalog.device_profile_command_steps(value_definition_id) WHERE value_definition_id IS NOT NULL;
CREATE INDEX device_command_steps_source_idx ON device_catalog.device_profile_command_steps(source_id);

CREATE FUNCTION device_catalog.validate_knowledge_record() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE profile_id bigint; point_profile bigint; point_type text; source_profile bigint; source_record jsonb;
        point_row integer; definition record; access_row record; bits integer; actual_row record;
BEGIN
 -- Validate the current final row for deferred updates/deletes, not a stale NEW image.
 IF TG_TABLE_NAME='device_point_value_definitions' THEN
  SELECT * INTO actual_row FROM device_catalog.device_point_value_definitions WHERE id=NEW.id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT device_model_profile_id,data_type,source_row_number INTO profile_id,point_type,point_row FROM device_catalog.device_profile_points WHERE id=actual_row.device_profile_point_id;
  IF point_row IS DISTINCT FROM actual_row.source_row_number THEN RAISE EXCEPTION 'Value definition evidence must reference its point source row' USING ERRCODE='23514'; END IF;
  IF EXISTS(SELECT 1 FROM device_catalog.device_profile_command_steps x WHERE x.value_definition_id=actual_row.id AND (x.device_profile_point_id<>actual_row.device_profile_point_id OR (x.step_kind='write_value' AND (actual_row.definition_kind<>'exact' OR actual_row.source_usage='excluded')))) THEN RAISE EXCEPTION 'Value update conflicts with an existing command step' USING ERRCODE='23514'; END IF;
  bits=CASE WHEN point_type='BOOL' THEN 1 WHEN point_type IN ('INT16','UINT16') THEN 16 WHEN point_type IN ('INT32','UINT32','FLOAT32') THEN 32 ELSE 64 END;
  IF actual_row.definition_kind<>'exact' AND actual_row.bit_offset+actual_row.bit_width>bits THEN RAISE EXCEPTION 'Bit field exceeds point width' USING ERRCODE='23514'; END IF;
  IF actual_row.definition_kind='exact' AND
   ((point_type='BOOL' AND actual_row.raw_value NOT IN (0,1)) OR
    (point_type LIKE 'UINT%' AND (actual_row.raw_value<0 OR actual_row.raw_value>=power(2::numeric,bits))) OR
    (point_type LIKE 'INT%' AND (actual_row.raw_value < -power(2::numeric,bits-1) OR actual_row.raw_value>=power(2::numeric,bits-1)))) THEN
   RAISE EXCEPTION 'Exact value exceeds point data type' USING ERRCODE='23514';
  END IF;
 ELSIF TG_TABLE_NAME='device_profile_commands' THEN
  SELECT * INTO actual_row FROM device_catalog.device_profile_commands WHERE id=NEW.id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  profile_id=actual_row.device_model_profile_id;
  IF EXISTS(SELECT 1 FROM device_catalog.device_profile_command_steps x JOIN device_catalog.device_profile_points p ON p.id=x.device_profile_point_id WHERE x.device_profile_command_id=actual_row.id AND p.device_model_profile_id<>profile_id) THEN RAISE EXCEPTION 'Command update conflicts with existing step profiles' USING ERRCODE='23514'; END IF;
 ELSE
  SELECT * INTO actual_row FROM device_catalog.device_profile_command_steps WHERE id=NEW.id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT device_model_profile_id INTO profile_id FROM device_catalog.device_profile_commands WHERE id=actual_row.device_profile_command_id;
  SELECT device_model_profile_id INTO point_profile FROM device_catalog.device_profile_points WHERE id=actual_row.device_profile_point_id;
  IF profile_id IS DISTINCT FROM point_profile THEN RAISE EXCEPTION 'Command step targets another profile' USING ERRCODE='23514'; END IF;
  SELECT * INTO access_row FROM device_catalog.protocol_point_mappings WHERE device_profile_point_id=actual_row.device_profile_point_id;
  IF actual_row.step_kind IN ('write_value','write_parameter') AND access_row.write_allowed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Write description targets a nonwritable point' USING ERRCODE='23514'; END IF;
  IF actual_row.step_kind='read_check' AND access_row.read_allowed IS DISTINCT FROM true THEN RAISE EXCEPTION 'Read description targets a nonreadable point' USING ERRCODE='23514'; END IF;
  IF actual_row.value_definition_id IS NOT NULL THEN
   SELECT * INTO definition FROM device_catalog.device_point_value_definitions WHERE id=actual_row.value_definition_id;
   IF definition.device_profile_point_id IS DISTINCT FROM actual_row.device_profile_point_id THEN RAISE EXCEPTION 'Command value belongs to another point' USING ERRCODE='23514'; END IF;
   IF actual_row.step_kind='write_value' AND (definition.definition_kind<>'exact' OR definition.source_usage='excluded') THEN RAISE EXCEPTION 'Write description cannot use a bit field or source-excluded value' USING ERRCODE='23514'; END IF;
  END IF;
 END IF;
 SELECT device_model_profile_id INTO source_profile FROM device_catalog.device_profile_sources WHERE id=actual_row.source_id;
 IF profile_id IS DISTINCT FROM source_profile THEN RAISE EXCEPTION 'Knowledge source belongs to another profile' USING ERRCODE='23514'; END IF;
 SELECT p.source_record INTO source_record FROM device_catalog.device_profile_points p WHERE p.device_model_profile_id=profile_id AND p.source_row_number=actual_row.source_row_number;
 IF source_record IS NULL OR position(actual_row.evidence_text IN coalesce(source_record->>actual_row.source_field,''))=0 THEN RAISE EXCEPTION 'Knowledge evidence is absent from the original source field' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER validate_knowledge_record AFTER INSERT OR UPDATE ON device_catalog.device_point_value_definitions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION device_catalog.validate_knowledge_record();
CREATE CONSTRAINT TRIGGER validate_knowledge_record AFTER INSERT OR UPDATE ON device_catalog.device_profile_commands DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION device_catalog.validate_knowledge_record();
CREATE CONSTRAINT TRIGGER validate_knowledge_record AFTER INSERT OR UPDATE ON device_catalog.device_profile_command_steps DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION device_catalog.validate_knowledge_record();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.device_profile_sources FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.device_point_value_definitions FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.device_profile_commands FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.device_profile_command_steps FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();

CREATE FUNCTION device_catalog.validate_knowledge_source() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actual record; profile record; item jsonb; original jsonb;
BEGIN
 SELECT * INTO actual FROM device_catalog.device_profile_sources WHERE id=NEW.id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 SELECT * INTO profile FROM device_catalog.device_model_profiles WHERE id=actual.device_model_profile_id;
 IF profile.source_sha256 IS NOT NULL AND (actual.evidence_sha256<>profile.source_sha256 OR actual.evidence_filename IS DISTINCT FROM profile.source_file) THEN RAISE EXCEPTION 'Reference evidence does not match profile source provenance' USING ERRCODE='23514'; END IF;
 FOR item IN SELECT * FROM jsonb_array_elements(actual.evidence) LOOP
  SELECT source_record INTO original FROM device_catalog.device_profile_points WHERE device_model_profile_id=actual.device_model_profile_id AND source_row_number=(item->>'row')::integer;
  IF coalesce(item->>'field','') NOT IN ('notes','name','register_name') OR coalesce(item->>'text','')='' OR original IS NULL OR position(item->>'text' IN coalesce(original->>(item->>'field'),''))=0 THEN RAISE EXCEPTION 'Reference evidence is absent from the original source' USING ERRCODE='23514'; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM device_catalog.device_point_value_definitions v JOIN device_catalog.device_profile_points p ON p.id=v.device_profile_point_id WHERE v.source_id=actual.id AND p.device_model_profile_id<>actual.device_model_profile_id) OR
    EXISTS(SELECT 1 FROM device_catalog.device_profile_commands c WHERE c.source_id=actual.id AND c.device_model_profile_id<>actual.device_model_profile_id) OR
    EXISTS(SELECT 1 FROM device_catalog.device_profile_command_steps x JOIN device_catalog.device_profile_commands c ON c.id=x.device_profile_command_id WHERE x.source_id=actual.id AND c.device_model_profile_id<>actual.device_model_profile_id) THEN
  RAISE EXCEPTION 'Reference update conflicts with existing knowledge profiles' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER validate_knowledge_source AFTER INSERT OR UPDATE ON device_catalog.device_profile_sources DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION device_catalog.validate_knowledge_source();
