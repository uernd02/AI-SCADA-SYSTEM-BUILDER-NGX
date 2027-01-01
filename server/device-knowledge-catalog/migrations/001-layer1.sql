-- Version 1: main-builder device knowledge catalog. Explicit CLI execution only.
CREATE SCHEMA device_catalog;

CREATE TABLE device_catalog.device_types (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
 name text NOT NULL CHECK (name = btrim(name) AND length(name) > 0),
 description text, is_active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX device_types_name_key ON device_catalog.device_types (lower(name));

CREATE TABLE device_catalog.device_brands (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
 name text NOT NULL CHECK (name = btrim(name) AND length(name) > 0),
 description text, is_active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX device_brands_name_key ON device_catalog.device_brands (lower(name));

CREATE TABLE device_catalog.device_type_brands (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 device_type_id bigint NOT NULL REFERENCES device_catalog.device_types(id),
 device_brand_id bigint NOT NULL REFERENCES device_catalog.device_brands(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (device_type_id, device_brand_id)
);
CREATE INDEX device_type_brands_brand_idx ON device_catalog.device_type_brands (device_brand_id);

CREATE TABLE device_catalog.device_models (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 device_type_brand_id bigint NOT NULL REFERENCES device_catalog.device_type_brands(id),
 model_code text NOT NULL CHECK (model_code ~ '^[A-Z0-9][A-Z0-9_-]*$'),
 model_name text NOT NULL CHECK (model_name = btrim(model_name) AND length(model_name) > 0),
 series text, description text, is_active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (device_type_brand_id, model_code)
);
CREATE UNIQUE INDEX device_models_name_key ON device_catalog.device_models (device_type_brand_id, lower(model_name));

CREATE TABLE device_catalog.protocols (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
 name text NOT NULL CHECK (name = btrim(name) AND length(name) > 0),
 protocol_family text, description text, is_active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX protocols_name_key ON device_catalog.protocols (lower(name));

CREATE TABLE device_catalog.physical_interfaces (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 code text NOT NULL UNIQUE CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
 name text NOT NULL CHECK (name = btrim(name) AND length(name) > 0),
 description text, is_active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX physical_interfaces_name_key ON device_catalog.physical_interfaces (lower(name));

CREATE TABLE device_catalog.device_protocol_support (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 device_model_id bigint NOT NULL REFERENCES device_catalog.device_models(id),
 protocol_id bigint NOT NULL REFERENCES device_catalog.protocols(id),
 physical_interface_id bigint NOT NULL REFERENCES device_catalog.physical_interfaces(id),
 support_status text NOT NULL DEFAULT 'unverified' CHECK (support_status IN ('unverified','verified','unsupported')),
 notes text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (device_model_id, protocol_id, physical_interface_id)
);
CREATE INDEX device_protocol_support_protocol_idx ON device_catalog.device_protocol_support (protocol_id);
CREATE INDEX device_protocol_support_interface_idx ON device_catalog.device_protocol_support (physical_interface_id);

CREATE FUNCTION device_catalog.touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 NEW.updated_at = clock_timestamp();
 RETURN NEW;
END;
$$;
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.device_types FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.device_brands FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.device_models FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.protocols FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.physical_interfaces FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();
CREATE TRIGGER touch_updated_at BEFORE UPDATE ON device_catalog.device_protocol_support FOR EACH ROW EXECUTE FUNCTION device_catalog.touch_updated_at();
