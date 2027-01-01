-- Builder-side extension of the existing protocol identity, outside its fingerprinted namespace.
CREATE TABLE IF NOT EXISTS public.ngx_protocol_packages (
  protocol_id bigint NOT NULL REFERENCES device_catalog.protocols(id) ON DELETE RESTRICT,
  version text NOT NULL CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  adapter_id text NOT NULL,
  manifest jsonb NOT NULL CHECK (jsonb_typeof(manifest)='object'),
  selectable boolean NOT NULL DEFAULT true,
  registered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(protocol_id,version),
  UNIQUE(adapter_id,version)
);

-- Byte-for-byte package and publisher pin for independent, offline exports.
CREATE TABLE IF NOT EXISTS public.ngx_driver_artifacts (
  adapter_id text NOT NULL,
  version text NOT NULL,
  archive bytea NOT NULL CHECK (octet_length(archive) BETWEEN 1 AND 2097152),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  public_key text NOT NULL,
  PRIMARY KEY(adapter_id,version),
  FOREIGN KEY(adapter_id,version) REFERENCES public.ngx_protocol_packages(adapter_id,version) ON DELETE CASCADE
);

-- All writer paths, including Communication & Tag, enforce the same selection rule.
CREATE OR REPLACE FUNCTION public.ngx_check_protocol_selection() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE devices jsonb; previous jsonb; d jsonb; version_key text; registered record;
BEGIN
  devices := NEW.config::jsonb->'devices';
  IF jsonb_typeof(devices) IS DISTINCT FROM 'array' THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' THEN previous := OLD.config::jsonb->'devices';
  ELSE SELECT s.config::jsonb->'devices' INTO previous FROM public.communication_settings s WHERE s.scope=NEW.scope; END IF;
  IF jsonb_typeof(previous) IS DISTINCT FROM 'array' THEN previous := '[]'::jsonb; END IF;
  FOR d IN SELECT value FROM jsonb_array_elements(devices) ORDER BY value->>'protocol' LOOP
    IF d->>'protocol' IS NULL THEN CONTINUE; END IF;
    version_key := coalesce(d->>'protocolVersion','1.0.0');
    IF EXISTS(SELECT FROM jsonb_array_elements(previous) old_device WHERE old_device->>'id'=d->>'id' AND old_device->>'protocol'=d->>'protocol'
      AND coalesce(old_device->>'protocolVersion','1.0.0')=version_key AND old_device->>'catalogProtocolId' IS NOT DISTINCT FROM d->>'catalogProtocolId') THEN CONTINUE; END IF;
    PERFORM pg_advisory_xact_lock(hashtext('ngx-package:' || (d->>'protocol')));
    SELECT * INTO registered FROM public.ngx_protocol_packages WHERE adapter_id=d->>'protocol' AND version=version_key;
    IF FOUND THEN
      IF NOT registered.selectable THEN RAISE EXCEPTION 'Protocol version is disabled for new selections' USING ERRCODE='23514'; END IF;
      IF d ? 'catalogProtocolId' AND d->>'catalogProtocolId'<>registered.protocol_id::text THEN RAISE EXCEPTION 'Catalog protocol does not match the selected adapter' USING ERRCODE='23514'; END IF;
      d := d || jsonb_build_object('protocolVersion',version_key,'catalogProtocolId',registered.protocol_id::text);
      SELECT jsonb_set(NEW.config::jsonb,ARRAY['devices',(i-1)::text],d)::text INTO NEW.config FROM jsonb_array_elements(devices) WITH ORDINALITY e(v,i) WHERE v->>'id'=d->>'id' LIMIT 1;
    ELSIF d ? 'protocolVersion' OR d ? 'catalogProtocolId' OR EXISTS(SELECT FROM public.ngx_protocol_packages WHERE adapter_id=d->>'protocol') THEN
      RAISE EXCEPTION 'Register the selected protocol version first' USING ERRCODE='23514';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER ngx_protocol_selection BEFORE INSERT OR UPDATE ON public.communication_settings
FOR EACH ROW EXECUTE FUNCTION public.ngx_check_protocol_selection();
