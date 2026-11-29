import importlib.util,unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location('tracking_export',Path(__file__).with_name('export_archive.py'));module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
class NormalizationTests(unittest.TestCase):
 def test_milliseconds_long_descriptions_and_source_timestamp_precision(self):
  a=dict(row=dict(description='Example\n界 '+('x'*3001),duration=812345,project_id=None,tag_ids=[51],start_date='2024-01-01',start_time='00:00:00'),observed='2026-01-01T01:00:00Z',job='analytics:31:1:1')
  r=dict(row=dict(id=101,start='2024-01-01T00:00:00Z',end='2024-01-01T00:13:32Z',dur=812000,uid=17,pid=None,tid=None,description='old',updated='2024-01-01T00:15:10.12345Z'),observed='2026-01-01T00:00:00Z',job='reports:31:1:1')
  o=dict(row=dict(id=101,start='2024-01-01T00:00:00Z',stop='2024-01-01T00:13:32Z',duration=812,user_id=17,workspace_id=31,description=a['row']['description'],tag_ids=[51],at='2024-01-01T00:15:10.12345Z'),observed='2026-01-01T00:30:00Z',job='original:101')
  row,tags=module.normalize(a,r,o,'UTC');self.assertEqual(row['duration_ms'],812345);self.assertEqual(row['description'],a['row']['description']);self.assertEqual(tags,[51]);self.assertTrue(row['source_updated_at'].endswith('.123450+00:00'))
 def test_running_entries_do_not_become_negative_elapsed_durations(self):
  o=dict(row=dict(id=102,start='2024-01-01T00:00:00Z',stop=None,duration=-1,user_id=17,workspace_id=31,description='',at='2024-01-01T00:00:00Z'),observed='2026-01-01T00:00:00Z',job='original:102')
  row,tags=module.normalize(None,None,o,'UTC');self.assertIsNone(row['duration_ms']);self.assertEqual(row['source_duration_seconds'],-1)
if __name__=='__main__':unittest.main()
