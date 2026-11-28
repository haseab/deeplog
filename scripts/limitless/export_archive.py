#!/usr/bin/env python3
"""Export an existing archive through one read-only SQLite snapshot. No cloud calls."""
import argparse, collections, datetime, gzip, hashlib, json, os, pathlib, sqlite3, threading, time, uuid

def stamp(value):
    if value is None or value == "": return None
    if isinstance(value, (int, float)):
        return datetime.datetime.fromtimestamp(value / (1000 if abs(value) > 1e11 else 1), datetime.timezone.utc).isoformat()
    result = datetime.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if result.tzinfo is None: raise ValueError("Source timestamp has no timezone")
    return result.astimezone(datetime.timezone.utc).isoformat()

def decode(value):
    return json.loads(value) if isinstance(value, str) else value

def source(kind, ident, raw, origin="limitless-api"):
    payload = decode(raw)
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
    ident = str(ident)
    key = str(uuid.uuid5(uuid.NAMESPACE_URL, origin + "/" + kind + "/" + ident + "/" + digest))
    return {"id": key, "source": origin, "kind": kind, "source_id": ident, "revision": digest, "payload": payload}

class Report:
    def __init__(self, root, total, recordings=0):
        self.lock = threading.Lock()
        self.recordings = recordings
        self.path = pathlib.Path.home()/".bb/processes/00-00-00-limitless-export.json"
        self.data = dict(id="limitless-logical-export", name="Limitless text export", path=str(root), status="running",
            phase="Exporting snapshot", stages=[dict(label="Export",state="current"),dict(label="Verify",state="pending")],
            metrics=[dict(label="Transcript nodes",done=0,total=total,unit="nodes",detail="Saved to immutable export batches")],
            pids=[os.getpid()], updatedAt=0, stale=False, detail="", retryAt=None)
        self.stop = threading.Event()
        self.publish()
        self.thread = threading.Thread(target=self.heartbeat, daemon=True); self.thread.start()
    def heartbeat(self):
        while not self.stop.wait(10): self.publish()
    def publish(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.lock:
            value = dict(self.data, updatedAt=int(time.time()*1000))
            tmp = self.path.with_suffix(".tmp"); tmp.write_text(json.dumps(value)); tmp.replace(self.path)
    def finish(self, ok):
        self.stop.set(); self.thread.join()
        self.data.update(status="complete" if ok else "error", phase="Exported" if ok else "Export failed",
            completedAt=int(time.time()*1000), stages=[dict(label="Export",state="complete" if ok else "current"),
                dict(label="Verify",state="complete" if ok else "pending")])
        self.publish()

def records(c):
    # Keep API IDs and native-only records already reconciled by the local archive.
    for r in c.execute("SELECT a.*, l.raw_json,l.updated_at AS api_updated_at,l.is_starred AS api_is_starred FROM all_lifelogs a LEFT JOIN lifelogs l ON l.id=a.id ORDER BY a.id"):
        raw = r["raw_json"] or json.dumps({"id":r["id"],"title":r["title"],"markdown":r["markdown"],"startTime":r["start_time"]})
        p = source("lifelogs",r["id"],raw,"limitless-api" if r["source"]=="api" else "limitless-native")
        yield "source_payloads", p
        yield "lifelogs", dict(id=r["id"],title=r["title"],markdown=r["markdown"],start_time=stamp(r["start_time"]),
            end_time=stamp(r["end_time"]),updated_at=stamp(r["api_updated_at"] or decode(raw).get("updatedAt")),is_starred=bool(r["api_is_starred"] if r["api_is_starred"] is not None else decode(raw).get("isStarred",False)),
            source=p["source"],payload_id=p["id"])
    known={"type","content","speakerName","speakerIdentifier","startTime","endTime","startOffsetMs","endOffsetMs","children"}
    for r in c.execute("SELECT s.*,l.start_time AS lifelog_start_time FROM transcript_segments s JOIN lifelogs l ON l.id=s.lifelog_id ORDER BY s.lifelog_id,s.ordinal"):
        value={k:r[k] for k in ["lifelog_id","node_path","parent_path","ordinal","type","content","speaker_name","speaker_identifier","start_offset_ms","end_offset_ms"]}
        for k in ["start_time","end_time","lifelog_start_time"]: value[k]=stamp(r[k])
        value["extra_json"]={k:v for k,v in decode(r["raw_json"]).items() if k not in known}
        yield "transcript_segments", value
    for r in c.execute("SELECT * FROM all_chats ORDER BY id"):
        raw=decode(r["raw_json"]); p=source("chats",r["id"],raw,"limitless-api" if r["source"]=="api" else "limitless-native")
        yield "source_payloads",p
        yield "chats",dict(id=r["id"],summary=r["summary"],created_at=stamp(r["created_at"]),started_at=stamp(raw.get("startedAt")),
            visibility=raw.get("visibility"),payload_id=p["id"])
        if r["source"]=="native":
            for i,m in enumerate(raw.get("messages",[])):
                yield "chat_messages",dict(chat_id=r["id"],ordinal=i,message_id=m.get("id"),text=m.get("text") or m.get("content"),
                    role=m.get("role"),user_name=m.get("userName"),created_at=stamp(m.get("createdAt")),
                    tool_calls_json=m.get("toolCalls"),tool_results_json=m.get("toolResults"),extra_json=m)
    for r in c.execute("SELECT * FROM chat_messages ORDER BY chat_id,ordinal"):
        value={k:r[k] for k in ["chat_id","ordinal","message_id","text","role","user_name"]}
        value.update(created_at=stamp(r["created_at"]),tool_calls_json=decode(r["tool_calls_json"]) if r["tool_calls_json"] else None,
            tool_results_json=decode(r["tool_results_json"]) if r["tool_results_json"] else None,extra_json=decode(r["raw_json"]))
        yield "chat_messages",value
    for r in c.execute("SELECT * FROM meetings ORDER BY id"):
        raw=decode(r["raw_json"]); m=raw.get("meeting.json",raw); p=source("meetings",r["id"],raw,"limitless-native")
        yield "source_payloads",p
        yield "meetings",dict(id=r["id"],title=r["title"],start_time=stamp(r["start_time"]),end_time=stamp(r["end_time"]),
            description=m.get("description"),participants=m.get("participants"),notes=raw.get("meeting-notes.json"),
            summaries=raw.get("meeting-summaries.json"),transcript=(raw.get("transcript.md") or {}).get("markdown"),payload_id=p["id"])
    for r in c.execute("SELECT * FROM reminders ORDER BY id"):
        raw=decode(r["raw_json"]);p=source("reminders",r["id"],raw,"limitless-native")
        yield "source_payloads",p
        yield "reminders",dict(id=r["id"],title=raw.get("title"),message_body=raw.get("messageBody"),status=raw.get("status"),
            created_at=stamp(raw.get("createdTimeMs")),updated_at=stamp(raw.get("updatedTimeMs")),due_at=stamp(raw.get("dueTimeMs")),
            completed_at=stamp(raw.get("completedTimeMs")),source_reference=raw.get("source"),payload_id=p["id"])
    for r in c.execute("SELECT * FROM pendants ORDER BY id"):
        raw=decode(r["raw_json"]);p=source("pendants",r["id"],raw,"limitless-native")
        yield "source_payloads",p
        yield "pendants",dict(id=r["id"],device_serial=raw.get("deviceSerial"),firmware_version=raw.get("firmwareVersion"),payload_id=p["id"])
    for r in c.execute("SELECT * FROM user_preferences ORDER BY id"):
        raw=decode(r["raw_json"]);p=source("user",r["id"],raw,"limitless-native")
        yield "source_payloads",p
        yield "user_preferences",dict(preferences=raw,payload_id=p["id"])
    for r in c.execute("SELECT * FROM native_records ORDER BY id"):
        # Preserve every native variant, including records without normalized IDs.
        yield "source_payloads",source(r["category"] or "unknown",r["source_id"] or ("record:"+str(r["id"])),r["raw_json"],"limitless-native-file")

def export_archive(db, destination, batch_bytes=4_000_000, reporting=True):
    out=pathlib.Path(destination);out.mkdir(parents=True,exist_ok=True,mode=0o700)
    if any(out.iterdir()): raise ValueError("Export directory must be empty")
    c=sqlite3.connect(pathlib.Path(db).resolve().as_uri()+"?mode=ro",uri=True)
    c.row_factory=sqlite3.Row;c.execute("PRAGMA query_only=ON");c.execute("BEGIN")
    expected=c.execute("SELECT count(*) FROM transcript_segments").fetchone()[0]
    report=Report(out,expected,c.execute("SELECT count(*) FROM all_lifelogs").fetchone()[0]) if reporting else None
    totals=collections.Counter();chunks=[];lines=[];size=0;payloads=set()
    def flush():
        nonlocal lines,size
        if not lines:return
        body="".join(lines).encode();compressed=gzip.compress(body,compresslevel=6,mtime=0)
        name="%06d.jsonl.gz"%len(chunks);p=out/name
        tmp=out/(name+".part");tmp.write_bytes(compressed);os.chmod(tmp,0o600);tmp.replace(p)
        chunks.append(dict(file=name,sha256=hashlib.sha256(compressed).hexdigest(),rows=len(lines),bytes=len(compressed)))
        lines=[];size=0
        if report:
            nodes=totals["transcript_segments"]
            report.data["phase"]="Exporting transcript nodes" if nodes else "Exporting recordings and source payloads"
            report.data["metrics"]=[dict(label="Transcript nodes" if nodes else "Recordings",done=nodes if nodes else totals["lifelogs"],total=expected if nodes else report.recordings,unit="nodes" if nodes else "recordings",detail="Saved to immutable export batches")]
            report.publish()
    ok=False
    try:
        for table,row in records(c):
            if table=="source_payloads":
                if row["id"] in payloads: continue
                payloads.add(row["id"])
            line=json.dumps({"table":table,"row":row},ensure_ascii=False,separators=(",",":"))+"\n"
            lines.append(line);size+=len(line.encode());totals[table]+=1
            if size>=batch_bytes:flush()
        flush()
        manifest=dict(version=1,createdAt=datetime.datetime.now(datetime.timezone.utc).isoformat(),counts=dict(totals),chunks=chunks,
            originalArchiveRetained=True,rawHttpResponseHistoryRetainedInOriginal=True)
        canonical=json.dumps(manifest,sort_keys=True,separators=(",",":")).encode()
        manifest["id"]=hashlib.sha256(canonical).hexdigest()
        p=out/"manifest.json";p.write_text(json.dumps(manifest,indent=2)+"\n");os.chmod(p,0o600)
        if totals["transcript_segments"]!=expected:raise ValueError("Transcript count changed inside snapshot")
        ok=True;return manifest
    finally:
        c.rollback();c.close()
        if report:report.finish(ok)

if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("--source",required=True);p.add_argument("--out",required=True)
    a=p.parse_args()
    try:
        m=export_archive(a.source,a.out)
        print(json.dumps({"status":"complete","counts":m["counts"],"batches":len(m["chunks"])}))
    except Exception as e:
        print(json.dumps({"status":"error","errorType":type(e).__name__}));raise SystemExit(1)
