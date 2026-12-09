"""Real planner/argument integration, all in memory; never sends a media request."""
import base64
from hashlib import sha256
import json
from pathlib import Path
import runpy
import unittest

ROOT = Path(__file__).resolve().parents[2]
limits = runpy.run_path(str(ROOT / 'jh-gemini-media-integration/scripts/media_input_limits.py'))
catalog = runpy.run_path(str(ROOT / 'jh-gemini-media-integration/scripts/tool_catalog.py'))
video = runpy.run_path(str(ROOT / 'jh-pyeonbiseo/scripts/gemini_video.py'))
MAX_IMAGE = limits['INLINE_IMAGE_MAX_BYTES']
BODY_MAX = limits['MCP_BODY_MAX_JS_CHARS']
PREVIEW = 'jh_gemini_media_preview'
PREFIX = 'mcp__codex_apps__developer_mode_mcp_'


def photo(size):
    return b'\x89PNG\r\n\x1a\n' + b'\x07' * (size-8)


def image_plan(data):
    return {'route':'bind_photo','tool':PREFIX+PREVIEW,
            'arguments':{'request':{'kind':'generation','taskRef':'fixture-task',
                'requestId':'fixture-request','userRequest':'이 사진으로 영상 만들어줘','prompt':'제주 바다'}},
            'photo':{'mimeType':'image/png','assetRef':'fixture:image','sha256':sha256(data).hexdigest()}}


class MediaInputContract(unittest.TestCase):
    def test_existing_photo_builder_accepts_boundary_and_preserves_original(self):
        data=photo(MAX_IMAGE)
        plan=image_plan(data)
        before=json.dumps(plan,sort_keys=True)
        arguments=video['preview_arguments'](plan,data)
        self.assertEqual(base64.b64decode(arguments['request']['image']['data']),data)
        self.assertEqual(json.dumps(plan,sort_keys=True),before)
        tool,reason=catalog['select_tool']([PREFIX+PREVIEW],PREVIEW,arguments)
        self.assertEqual((tool,reason),(PREFIX+PREVIEW,None))

    def test_existing_photo_builder_blocks_oversize_without_truncation(self):
        data=photo(MAX_IMAGE+1)
        self.assertEqual(len(base64.b64encode(data)),limits['INLINE_IMAGE_MAX_BASE64_CHARS'])
        with self.assertRaisesRegex(ValueError,'invalid image size'):
            video['preview_arguments'](image_plan(data),data)
        arguments={'request':{'image':{'data':base64.b64encode(data).decode()}}}
        self.assertEqual(catalog['select_tool']([PREVIEW],PREVIEW,arguments),
                         (None,'image_inline_limit_exceeded'))

    def test_exact_rpc_body_includes_id_and_metadata_and_has_no_network_side_effect(self):
        args=video['preview_arguments'](image_plan(photo(8)),photo(8))
        body=limits['serialize_tool_call'](PREFIX+PREVIEW,args,'fixture-rpc',metadata={'progressToken':'fixture'})
        wire=json.loads(body)
        self.assertEqual(wire['id'],'fixture-rpc')
        self.assertEqual(wire['params']['arguments'],args)
        self.assertEqual(wire['params']['name'],PREVIEW)
        self.assertEqual(wire['params']['_meta'],{'progressToken':'fixture'})
        with self.assertRaisesRegex(ValueError,'gemini_mcp_body_too_large'):
            limits['serialize_tool_call'](PREVIEW,args,1,metadata={'fixture':'m'*BODY_MAX})

    def test_exact_boundary_and_utf16_are_not_confused_with_utf8(self):
        for offset in (-1,0,1):
            serialized='{"fixture":"'+'x'*(BODY_MAX-14+offset)+'"}'
            self.assertEqual(len(serialized),BODY_MAX+offset)
            self.assertEqual(limits['body_metrics'](serialized)['fits'],offset<=0)
        sample=json.dumps({'fixture':'가😀'},ensure_ascii=False,separators=(',',':'))
        metrics=limits['body_metrics'](sample)
        self.assertEqual(metrics['jsStringLength'],len(sample.encode('utf-16-le'))//2)
        self.assertEqual(metrics['utf8Bytes'],len(sample.encode()))
        self.assertGreater(metrics['utf8Bytes'],metrics['jsStringLength'])
        self.assertEqual(limits['body_metrics']('\ud800')['utf8Bytes'],3)
        wire=limits['serialize_tool_call'](PREVIEW,{'fixture':'\ud800'},1)
        self.assertIn('\\ud800',wire)
        wire.encode('utf-8')

    def test_unknown_wire_extension_is_not_counted_as_planner_success(self):
        args={'request':{'fixture':'x'},'command_id':'c'*BODY_MAX}
        self.assertEqual(catalog['select_tool']([PREVIEW],PREVIEW,args),(None,'gemini_mcp_body_too_large'))
        self.assertEqual(catalog['select_tool']([],PREVIEW,args),(None,None))
        with self.assertRaisesRegex(ValueError,'invalid_media_tool_call'):
            limits['serialize_tool_call'](PREVIEW,{'fixture':float('nan')},1)


if __name__=='__main__':
    unittest.main()
