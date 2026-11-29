#!/usr/bin/env python3
"""Normalize private Toggl source records, retaining every archived source revision."""
import collections,datetime,gzip,hashlib,json,os,sqlite3,sys,threading,time,re
from pathlib import Path
from zoneinfo import ZoneInfo

def digest(s):return hashlib.sha256(s.encode('utf-8')).hexdigest()
def has_nul(v):
 if isinstance(v,str):return '\x00' in v
 if isinstance(v,dict):return any(has_nul(k) or has_nul(x) for k,x in v.items())
 if isinstance(v,list):return any(has_nul(x) for x in v)
 return False
def canonical(v):return json.dumps(v,ensure_ascii=False,sort_keys=True,separators=(',',':'))
def parse_time(v):
 normalized=re.sub(r"\.(\d+)(?=Z$|[+-]\d\d:\d\d$|$)",lambda m:"."+m.group(1).ljust(6,"0")[:6],v)
 return datetime.datetime.fromisoformat(normalized.replace("Z","+00:00"))
def stamp(v):
 if v is None:return None
 return parse_time(v).isoformat()
def normalize(a,r,o,timezone):
 av,rv,ov=(x.get('row',{}) if x else {} for x in (a,r,o))
 prefer_original=bool(o and (not r or o['observed']>=r['observed']))
 base=ov if prefer_original else rv
 if not base:raise ValueError('Entry has no timestamp-bearing canonical representation')
 start=base['start'];stop=base.get('stop') if prefer_original else base.get('end')
 local=parse_time(start).astimezone(ZoneInfo(timezone))
 if a and av.get('start_date') and (av['start_date']!=local.date().isoformat() or av['start_time'][:8]!=local.strftime('%H:%M:%S')):
  raise ValueError('Source start timestamps disagree; refresh before import')
 if a and av.get('start_time'):
  wall=parse_time(av['start_date']+'T'+av['start_time'])
  precise=wall.replace(tzinfo=ZoneInfo(timezone),fold=local.fold)
  if precise.utcoffset()!=local.utcoffset():raise ValueError('Source timestamp timezone is ambiguous')
  start=precise.isoformat();local=precise
 observed=max(x['observed'] for x in (a,r,o) if x)
 primary=a if a and a['observed']>= (o if prefer_original else r)['observed'] else (o if prefer_original else r)
 description=primary['row'].get('description') or ''
 if '\x00' in description:raise ValueError('NUL description requires an explicit binary-preservation path')
 running=stop is None and prefer_original and ov.get('duration',0)<0
 duration=None if running else av.get('duration', (ov.get('duration',0)*1000 if prefer_original else rv.get('dur')))
 if duration is not None and (not isinstance(duration,int) or isinstance(duration,bool)):raise ValueError('Duration is not exact integer milliseconds')
 if a and not running and stop is not None and duration is not None:
  end=parse_time(start).astimezone(datetime.timezone.utc)+datetime.timedelta(milliseconds=duration)
  if abs((end-parse_time(stop)).total_seconds())>2:raise ValueError('Source stop timestamps disagree beyond precision')
  stop=end.isoformat()
 if a and prefer_original and not running and ov.get('duration') is not None and duration//1000!=ov['duration']:
  raise ValueError('Source durations disagree beyond representation precision')
 project=primary['row'].get('project_id') if primary is a or primary is o else rv.get('pid')
 tags=av.get('tag_ids',[]) if primary is a else ov.get('tag_ids',av.get('tag_ids',[]))
 if len(tags)!=len(set(tags)):raise ValueError('Duplicate tag identity in source')
 workspace=ov.get('workspace_id',ov.get('wid')) if prefer_original else int(r['job'].split(':')[1])
 user=ov.get('user_id',ov.get('uid')) if prefer_original else rv.get('uid')
 result=dict(legacy_id=int(base['id']),toggl_id=int(base['id']),workspace_source_id=workspace,user_source_id=user,
  project_source_id=project,task_source_id=ov.get('task_id') if prefer_original else rv.get('tid'),
  description=description,description_sha256=digest(description),start_time=stamp(start),stop_time=stamp(stop),duration_ms=duration,
  source_duration_seconds=ov.get('duration') if prefer_original else None,billable=ov.get('billable') if prefer_original else rv.get('is_billable'),
  deleted_at=stamp(ov.get('server_deleted_at')) if prefer_original else None,source_updated_at=stamp(ov.get('at') if prefer_original else rv.get('updated')),
  source_observed_at=observed,source_local_date=av.get('start_date',local.date().isoformat()))
 for name in ['workspace_source_id','user_source_id']:
  if not isinstance(result[name],int) or result[name]<=0:raise ValueError('Missing source identity')
 return result,tags

class Writer:
 def __init__(self,directory):self.directory=directory;self.rows=[];self.size=0;self.chunks=[];self.counts=collections.Counter();self.saved=collections.Counter()
 def write(self,table,row):
  text=canonical(dict(table=table,row=row))+'\n'
  if self.rows and (self.size+len(text.encode())>4000000 or len(self.rows)>=5000):self.flush()
  self.rows.append(text);self.size+=len(text.encode());self.counts[table]+=1
 def flush(self):
  if not self.rows:return
  filename=f'{len(self.chunks):06d}.jsonl.gz';raw=gzip.compress(''.join(self.rows).encode(),mtime=0);p=self.directory/filename
  tmp=p.with_suffix('.tmp')
  with tmp.open('wb') as f:f.write(raw);f.flush();os.fsync(f.fileno())
  tmp.chmod(0o600);tmp.replace(p)
  for line in self.rows:self.saved[json.loads(line)['table']]+=1
  self.chunks.append(dict(file=filename,sha256=hashlib.sha256(raw).hexdigest(),rows=len(self.rows)));self.rows=[];self.size=0

def export(source,destination):
 source=Path(source);dest=Path(destination);dest.mkdir(parents=True,exist_ok=True,mode=0o700)
 if (dest/'manifest.json').exists():raise ValueError('Select a new destination; existing manifests are immutable')
 db=sqlite3.connect(str(source/'archive.sqlite'));db.execute('PRAGMA query_only=ON');db.execute('BEGIN')
 meta={k:json.loads(v) for k,v in db.execute('SELECT key,value FROM meta')};profile=json.loads(db.execute("SELECT payload FROM records WHERE kind='profile' ORDER BY id DESC LIMIT 1").fetchone()[0]);timezone=meta['profileTimeZone']
 if profile['id']!=meta['userId']:raise ValueError('Archive identity mismatch')
 w=Writer(dest)
 total=db.execute('SELECT count(*) FROM entry_ids').fetchone()[0];stop=threading.Event()
 reportfile=Path.home()/'.bb/processes/!00-00-00-tracking-normalize.json';reportfile.parent.mkdir(parents=True,exist_ok=True)
 report=dict(id='tracking-normalize',name='Prepare time-tracking import',path='',status='running',phase='Normalizing source entries',stages=[],metrics=[],pids=[os.getpid()],updatedAt=0,stale=False,detail='',retryAt=None)
 def publish():
  report['updatedAt']=int(time.time()*1000);report['metrics']=[dict(label='Entries saved',done=w.saved['time_entries'],total=total,unit='entries',detail='Verified import batches')]
  tmp=reportfile.with_suffix('.tmp');tmp.write_text(json.dumps(report));tmp.replace(reportfile)
 def heartbeat():
  while not stop.wait(10):publish()
 thread=threading.Thread(target=heartbeat,daemon=True);thread.start();publish()
 w.write('tracking_accounts',dict(toggl_user_id=profile['id'],timezone=timezone,profile=profile,source_watermark=meta.get('incrementalWatermark',meta['until'])))
 def latest(kind):return db.execute('SELECT r.source_id,r.payload FROM records r JOIN (SELECT source_id,max(id) id FROM records WHERE kind=? GROUP BY source_id) x ON r.id=x.id',(kind,))
 workspaces={};projects={};tags={};tasks={}
 for i,p in latest('workspaces'):
  v=json.loads(p);workspaces[int(i)]=v;w.write('tracking_workspaces',dict(source_id=int(i),name=v.get('name'),organization_id=v.get('organization_id'),payload=v))
 for i,p in latest('projects'):
  v=json.loads(p);projects[int(i)]=v;w.write('tracking_projects',dict(source_id=int(i),workspace_source_id=v.get('workspace_id',v.get('wid')),name=v.get('name'),active=v.get('active'),color=v.get('color'),payload=v))
 for i,p in latest('tags'):
  v=json.loads(p);tags[int(i)]=v;w.write('tracking_tags',dict(source_id=int(i),workspace_source_id=v.get('workspace_id',v.get('wid')),name=v.get('name'),payload=v))
 for tid,pid,name in db.execute("SELECT DISTINCT json_extract(payload,'$.tid'),json_extract(payload,'$.pid'),json_extract(payload,'$.task') FROM records WHERE kind='entries_report' AND json_extract(payload,'$.tid') IS NOT NULL"):
  tasks[tid]=dict(source_id=tid,project_source_id=pid,name=name,payload=dict(id=tid,project_id=pid,name=name),partial_metadata=True)
 for tid,pid in db.execute("SELECT DISTINCT json_extract(payload,'$.task_id'),json_extract(payload,'$.project_id') FROM records WHERE kind='entries' AND json_extract(payload,'$.task_id') IS NOT NULL"):
  tasks.setdefault(tid,dict(source_id=tid,project_source_id=pid,name=None,payload=dict(id=tid,project_id=pid),partial_metadata=True))
 for key in sorted(tasks):w.write('tracking_tasks',tasks[key])
 expected=[];stats=collections.defaultdict(lambda:dict(entries=0,duration_ms=0,zero=0,long=0,running=0,deleted=0,over20=0,over2000=0,over2500=0,over2950=0));description_hasher=hashlib.sha256();entry_hasher=hashlib.sha256()
 query="""WITH latest AS MATERIALIZED (SELECT kind,source_id,max(id) id FROM records WHERE kind IN ('entries_analytics','entries_report','entries') GROUP BY kind,source_id)
 SELECT e.source_id,a.payload,a.observed_at,a.job_key,r.payload,r.observed_at,r.job_key,o.payload,o.observed_at,o.job_key
 FROM entry_ids e
 LEFT JOIN latest la ON la.kind='entries_analytics' AND la.source_id=e.source_id LEFT JOIN records a ON a.id=la.id
 LEFT JOIN latest lr ON lr.kind='entries_report' AND lr.source_id=e.source_id LEFT JOIN records r ON r.id=lr.id
 LEFT JOIN latest lo ON lo.kind='entries' AND lo.source_id=e.source_id LEFT JOIN records o ON o.id=lo.id
 ORDER BY length(e.source_id),e.source_id"""
 for record in db.execute(query):
  source_id,*values=record;representations=[dict(row=json.loads(values[n]),observed=values[n+1],job=values[n+2]) if values[n] else None for n in (0,3,6)]
  row,entry_tags=normalize(*representations,timezone)
  if row['workspace_source_id'] not in workspaces or (row['project_source_id'] is not None and row['project_source_id'] not in projects) or any(t not in tags for t in entry_tags):raise ValueError('Unresolved workspace, project or tag reference')
  if row['user_source_id']!=profile['id']:raise ValueError('Entry belongs to a different source account')
  w.write('time_entries',row)
  for ordinal,t in enumerate(entry_tags):w.write('time_entry_tags',dict(entry_legacy_id=row['legacy_id'],tag_source_id=t,ordinal=ordinal))
  key=row['source_local_date'][:7];s=stats[key];s['entries']+=1;s['deleted']+=row['deleted_at'] is not None;s['running']+=row['duration_ms'] is None
  if row['deleted_at'] is None and row['duration_ms'] is not None:s['duration_ms']+=row['duration_ms'];s['zero']+=row['duration_ms']==0;s['long']+=row['duration_ms']>86400000
  for n in [20,2000,2500,2950]:s['over'+str(n)]+=len(row['description'])>n
  description_hasher.update((str(row['legacy_id'])+':'+row['description_sha256']+'\n').encode())
  entry_hasher.update((canonical(row)+'\n').encode())
 w.flush()
 report['phase']='Preserving source revisions';publish()
 for kind,i,sha,payload,observed in db.execute('SELECT kind,source_id,sha256,payload,observed_at FROM records ORDER BY kind,length(source_id),source_id,sha256'):
  if digest(payload)!=sha:raise ValueError('Source row hash mismatch')
  parsed=json.loads(payload)
  if has_nul(parsed):raise ValueError('NUL source payload needs explicit binary preservation')
  w.write('source_records',dict(kind=kind,source_id=i,sha256=sha,payload_text=payload,payload=parsed,observed_at=observed))
 w.flush();gaps=db.execute("SELECT count(*) FROM jobs WHERE kind='tasks' AND status='gap'").fetchone()[0];db.close()
 body=dict(version=1,source='toggl',user_id=profile['id'],timezone=timezone,watermark=meta.get('incrementalWatermark',meta['until']),counts=dict(w.counts),months=dict(sorted(stats.items())),descriptions_sha256=description_hasher.hexdigest(),entries_sha256=entry_hasher.hexdigest(),chunks=w.chunks,limitations=dict(taskMetadataGaps=gaps,originalSnapshotsPolicy='bounded samples and incremental changes; exhaustive individual hydration disabled'))
 manifest=dict(id=digest(canonical(body)),**body);(dest/'manifest.json').write_text(canonical(manifest));(dest/'manifest.json').chmod(0o600)
 stop.set();thread.join();report.update(status='complete',phase='Import batches verified and saved',completedAt=int(time.time()*1000));publish()
 print(json.dumps(dict(id=manifest['id'],counts=body['counts'],batches=len(w.chunks))))
 return manifest
if __name__=='__main__':
 try:export(sys.argv[1],sys.argv[2])
 except Exception:
  p=Path.home()/'.bb/processes/!00-00-00-tracking-normalize.json'
  if p.exists():
   report=json.loads(p.read_text());report.update(status='error',phase='Normalization stopped; original source preserved',completedAt=int(time.time()*1000),updatedAt=int(time.time()*1000));tmp=p.with_suffix('.tmp');tmp.write_text(json.dumps(report));tmp.replace(p)
  raise
