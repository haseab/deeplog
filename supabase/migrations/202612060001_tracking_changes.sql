-- Revisions are allocated under an owner row lock, so cursor order is commit
-- order. Wall-clock timestamps and independent sequences cannot guarantee this.
CREATE TABLE public.tracking_changes (
 owner_id uuid PRIMARY KEY REFERENCES auth.users(id),
 revision bigint NOT NULL DEFAULT 0,
 metadata_revision bigint NOT NULL DEFAULT 0
);
INSERT INTO public.tracking_changes(owner_id) SELECT owner_id FROM public.tracking_accounts;
ALTER TABLE public.tracking_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tracking_changes FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.tracking_changes TO authenticated;
GRANT ALL ON public.tracking_changes TO service_role;
CREATE POLICY owner_read ON public.tracking_changes FOR SELECT TO authenticated USING(owner_id=(SELECT auth.uid()));
-- One latest marker per entry, including physical deletions. No entry contents.
CREATE TABLE tracking_private.entry_changes (
 owner_id uuid NOT NULL REFERENCES auth.users(id), legacy_id bigint NOT NULL,
 revision bigint NOT NULL, PRIMARY KEY(owner_id,legacy_id)
);
CREATE INDEX entry_changes_cursor ON tracking_private.entry_changes(owner_id,revision);
ALTER TABLE tracking_private.entry_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON tracking_private.entry_changes FROM PUBLIC,anon,authenticated;
GRANT ALL ON tracking_private.entry_changes TO service_role;

CREATE FUNCTION tracking_private.changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE who uuid; entry bigint; version bigint;
BEGIN
 who:=CASE WHEN TG_OP='DELETE' THEN OLD.owner_id ELSE NEW.owner_id END;
 INSERT INTO public.tracking_changes(owner_id,revision,metadata_revision) VALUES(who,1,CASE WHEN TG_TABLE_NAME='time_entries' THEN 0 ELSE 1 END)
 ON CONFLICT(owner_id) DO UPDATE SET revision=public.tracking_changes.revision+1,
 metadata_revision=CASE WHEN TG_TABLE_NAME='time_entries' THEN public.tracking_changes.metadata_revision ELSE public.tracking_changes.revision+1 END
 RETURNING revision INTO version;
 IF TG_TABLE_NAME='time_entries' THEN
  entry:=CASE WHEN TG_OP='DELETE' THEN OLD.legacy_id ELSE NEW.legacy_id END;
  INSERT INTO tracking_private.entry_changes VALUES(who,entry,version)
  ON CONFLICT(owner_id,legacy_id) DO UPDATE SET revision=excluded.revision;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER tracking_entry_changed AFTER INSERT OR UPDATE OR DELETE ON public.time_entries FOR EACH ROW EXECUTE FUNCTION tracking_private.changed();
CREATE TRIGGER tracking_project_changed AFTER INSERT OR UPDATE OR DELETE ON public.tracking_projects FOR EACH ROW EXECUTE FUNCTION tracking_private.changed();
CREATE TRIGGER tracking_tag_changed AFTER INSERT OR UPDATE OR DELETE ON public.tracking_tags FOR EACH ROW EXECUTE FUNCTION tracking_private.changed();
CREATE TRIGGER tracking_workspace_changed AFTER INSERT OR UPDATE OR DELETE ON public.tracking_workspaces FOR EACH ROW EXECUTE FUNCTION tracking_private.changed();
CREATE TRIGGER tracking_account_changed AFTER INSERT OR UPDATE OR DELETE ON public.tracking_accounts FOR EACH ROW EXECUTE FUNCTION tracking_private.changed();
-- Direct tag association changes must also wake clients. These updates leave the
-- entry's edit revision alone; tracking_mutate already increments it once.
CREATE FUNCTION tracking_private.tags_changed() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 UPDATE public.time_entries SET updated_at=clock_timestamp()
 WHERE owner_id=CASE WHEN TG_OP='DELETE' THEN OLD.owner_id ELSE NEW.owner_id END
 AND legacy_id=CASE WHEN TG_OP='DELETE' THEN OLD.entry_legacy_id ELSE NEW.entry_legacy_id END;
 RETURN NULL;
END $$;
CREATE TRIGGER tracking_entry_tags_changed AFTER INSERT OR UPDATE OR DELETE ON public.time_entry_tags FOR EACH ROW EXECUTE FUNCTION tracking_private.tags_changed();

CREATE FUNCTION tracking_private.live_entry(p_owner uuid,p_id bigint) RETURNS jsonb LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT tracking_private.entry_json(p_owner,p_id)||jsonb_build_object('revision',e.revision::text,
 'project_name',coalesce(p.name,'No Project'),'project_color',coalesce(p.color,'#6b7280'))
 FROM public.time_entries e LEFT JOIN public.tracking_projects p ON p.owner_id=e.owner_id AND p.source_id=e.project_source_id
 WHERE e.owner_id=p_owner AND e.legacy_id=p_id AND e.deleted_at IS NULL
$$;
-- A single statement snapshot returns entries, metadata, current timer and the
-- exact revision they belong to. All bigint cursors travel as strings.
CREATE FUNCTION public.tracking_read(p_owner uuid,p_from timestamptz,p_to timestamptz,p_after bigint DEFAULT NULL,p_limit integer DEFAULT 100,p_offset integer DEFAULT 0,p_before_start timestamptz DEFAULT NULL,p_before_id bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE clock public.tracking_changes; answer jsonb; ids bigint[]; cursor bigint; more boolean; count_rows bigint; remaining bigint;
BEGIN
 IF p_limit<1 OR p_limit>5000 OR p_offset<0 OR p_from>=p_to OR p_after<0 THEN RAISE EXCEPTION 'Invalid change range'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.tracking_accounts WHERE owner_id=p_owner AND storage_enabled) THEN RAISE EXCEPTION 'Storage is not enabled'; END IF;
 SELECT * INTO clock FROM public.tracking_changes WHERE owner_id=p_owner;
 IF p_after IS NOT NULL AND p_after>clock.revision THEN
  RETURN jsonb_build_object('reset',true,'revision',clock.revision::text);
 END IF;
 IF p_after IS NULL THEN
  SELECT count(*) INTO count_rows FROM public.time_entries WHERE owner_id=p_owner AND deleted_at IS NULL AND start_time>=p_from AND start_time<p_to;
  SELECT count(*) INTO remaining FROM public.time_entries WHERE owner_id=p_owner AND deleted_at IS NULL AND start_time>=p_from AND start_time<p_to AND (p_before_start IS NULL OR (start_time,legacy_id)<(p_before_start,p_before_id));
  SELECT coalesce(jsonb_agg(tracking_private.live_entry(p_owner,s.legacy_id) ORDER BY s.start_time DESC,s.legacy_id DESC),'[]') INTO answer
  FROM (SELECT legacy_id,start_time FROM public.time_entries WHERE owner_id=p_owner AND deleted_at IS NULL AND start_time>=p_from AND start_time<p_to AND (p_before_start IS NULL OR (start_time,legacy_id)<(p_before_start,p_before_id)) ORDER BY start_time DESC,legacy_id DESC LIMIT p_limit OFFSET p_offset)s;
  cursor:=coalesce(clock.revision,0);more:=remaining>p_offset+p_limit;
 ELSE
  SELECT array_agg(s.legacy_id ORDER BY s.revision),max(s.revision) INTO ids,cursor
  FROM (SELECT legacy_id,revision FROM tracking_private.entry_changes WHERE owner_id=p_owner AND revision>p_after ORDER BY revision LIMIT p_limit)s;
  more:=EXISTS(SELECT 1 FROM tracking_private.entry_changes WHERE owner_id=p_owner AND revision>coalesce(cursor,p_after));
  IF NOT more THEN cursor:=coalesce(clock.revision,0); END IF;
  SELECT coalesce(jsonb_agg(tracking_private.live_entry(p_owner,e.legacy_id) ORDER BY e.start_time DESC,e.legacy_id DESC),'[]') INTO answer
  FROM public.time_entries e WHERE e.owner_id=p_owner AND e.legacy_id=ANY(ids) AND e.deleted_at IS NULL AND e.start_time>=p_from AND e.start_time<p_to;
 END IF;
 RETURN jsonb_build_object('revision',cursor::text,'currentRevision',coalesce(clock.revision,0)::text,'timeEntries',answer,'hasMoreChanges',p_after IS NOT NULL AND more,
 'removed',CASE WHEN p_after IS NULL THEN '[]'::jsonb ELSE (SELECT coalesce(jsonb_agg(i),'[]') FROM unnest(ids)i WHERE NOT EXISTS(SELECT 1 FROM public.time_entries e WHERE e.owner_id=p_owner AND e.legacy_id=i AND e.deleted_at IS NULL AND e.start_time>=p_from AND e.start_time<p_to)) END,
 'current',(SELECT tracking_private.live_entry(p_owner,legacy_id) FROM public.time_entries WHERE owner_id=p_owner AND deleted_at IS NULL AND stop_time IS NULL ORDER BY start_time DESC,legacy_id DESC LIMIT 1),
 'projects',CASE WHEN p_after IS NULL OR clock.metadata_revision>p_after THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',source_id,'name',name,'color',color) ORDER BY source_id),'[]') FROM public.tracking_projects WHERE owner_id=p_owner AND active) END,
 'tags',CASE WHEN p_after IS NULL OR clock.metadata_revision>p_after THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('id',source_id,'name',name) ORDER BY source_id),'[]') FROM public.tracking_tags WHERE owner_id=p_owner) END,
 'pagination',CASE WHEN p_after IS NULL THEN jsonb_build_object('limit',p_limit,'page',p_offset/p_limit,'hasMore',more,'total',count_rows) END);
END $$;

CREATE FUNCTION public.tracking_current(p_owner uuid) RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT jsonb_build_object('revision',coalesce(c.revision,0)::text,'entry',
  (SELECT tracking_private.live_entry(p_owner,legacy_id) FROM public.time_entries WHERE owner_id=p_owner AND deleted_at IS NULL AND stop_time IS NULL ORDER BY start_time DESC,legacy_id DESC LIMIT 1))
 FROM public.tracking_accounts a LEFT JOIN public.tracking_changes c ON c.owner_id=a.owner_id WHERE a.owner_id=p_owner AND a.storage_enabled
$$;
REVOKE ALL ON FUNCTION public.tracking_current(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_current(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.tracking_read(uuid,timestamptz,timestamptz,bigint,integer,integer,timestamptz,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tracking_read(uuid,timestamptz,timestamptz,bigint,integer,integer,timestamptz,bigint) TO service_role;
REVOKE ALL ON FUNCTION tracking_private.changed(),tracking_private.tags_changed(),tracking_private.live_entry(uuid,bigint) FROM PUBLIC,anon,authenticated;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime') THEN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.tracking_changes;
 END IF;
END $$;
NOTIFY pgrst,'reload schema';
