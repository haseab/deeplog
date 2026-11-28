import importlib.util, json, pathlib, sqlite3, tempfile, unittest
spec=importlib.util.spec_from_file_location("export_archive",pathlib.Path(__file__).with_name("export_archive.py"))
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
class ExportTests(unittest.TestCase):
 def test_snapshot_preserves_literal_text_unknown_fields_and_native_variants(self):
  with tempfile.TemporaryDirectory() as d:
   root=pathlib.Path(d);db=root/"source.sqlite";c=sqlite3.connect(db)
   c.executescript("""
CREATE TABLE lifelogs(id TEXT,title TEXT,markdown TEXT,start_time TEXT,end_time TEXT,raw_json TEXT,updated_at TEXT,is_starred INTEGER);
CREATE VIEW all_lifelogs AS SELECT id,title,markdown,start_time,end_time,'api' AS source FROM lifelogs;
CREATE TABLE transcript_segments(lifelog_id TEXT,node_path TEXT,parent_path TEXT,ordinal INTEGER,type TEXT,content TEXT,speaker_name TEXT,speaker_identifier TEXT,start_time TEXT,end_time TEXT,start_offset_ms REAL,end_offset_ms REAL,raw_json TEXT);
CREATE TABLE chats(id TEXT,summary TEXT,created_at TEXT,raw_json TEXT);
CREATE VIEW all_chats AS SELECT id,summary,created_at,raw_json,'api' AS source FROM chats;
CREATE TABLE chat_messages(chat_id TEXT,ordinal INTEGER,message_id TEXT,text TEXT,role TEXT,user_name TEXT,created_at TEXT,tool_calls_json TEXT,tool_results_json TEXT,raw_json TEXT);
CREATE TABLE meetings(id TEXT,title TEXT,start_time TEXT,end_time TEXT,raw_json TEXT);
CREATE TABLE reminders(id TEXT,raw_json TEXT);
CREATE TABLE pendants(id TEXT,raw_json TEXT);
CREATE TABLE user_preferences(id TEXT,raw_json TEXT);
CREATE TABLE native_records(id INTEGER,category TEXT,source_id TEXT,raw_json TEXT);
""")
   text="Exact 75%_done! Café\nSecond line."
   raw=json.dumps({"id":"example-record","isStarred":True,"updatedAt":"2026-01-02T00:00:00Z","contents":[]})
   c.execute("INSERT INTO lifelogs(id,title,markdown,start_time,end_time,raw_json) VALUES(?,?,?,?,?,?)",("example-record","Example",text,"2026-01-01T00:00:00Z",None,raw))
   c.execute("INSERT INTO transcript_segments VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",("example-record","0",None,0,"blockquote",text,None,None,None,None,0,20,json.dumps({"content":text,"confidence":0.9})))
   c.execute("INSERT INTO native_records VALUES(?,?,?,?)",(1,"user","example-profile",json.dumps({"customDictionaryWords":"Example"})))
   c.commit();before=c.execute("SELECT raw_json FROM lifelogs").fetchone()[0];c.close()
   manifest=module.export_archive(db,root/"export",batch_bytes=100,reporting=False)
   import gzip
   rows=[]
   for chunk in manifest["chunks"]:rows += [json.loads(s) for s in gzip.decompress((root/"export"/chunk["file"]).read_bytes()).decode().splitlines()]
   segment=next(r["row"] for r in rows if r["table"]=="transcript_segments")
   self.assertEqual(segment["content"],text);self.assertEqual(segment["extra_json"],{"confidence":0.9})
   self.assertEqual(manifest["counts"]["source_payloads"],2)
   self.assertTrue(next(r["row"] for r in rows if r["table"]=="lifelogs")["is_starred"])
   c=sqlite3.connect(db);self.assertEqual(c.execute("SELECT raw_json FROM lifelogs").fetchone()[0],before);c.close()
 def test_naive_timestamps_fail_instead_of_guessing_a_timezone(self):
  with self.assertRaises(ValueError):module.stamp("2026-01-01T12:00:00")
if __name__=="__main__":unittest.main()
