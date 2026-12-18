import json
import unittest
from scripts.model_catalog import project

class TestCatalog(unittest.TestCase):
    def test_only_mapped_capabilities_not_keys_or_expanded_limits(self):
        cfg = {'oauth': {'model-alias': {'codex': [{'name':'a','alias':'codex/a'}]}},
               'api-keys': {'openai-compatibility': [{'base-url':'https://api.commandcode.ai/provider/v1',
                    'keys':['never-export'], 'models':[{'name':'other','alias':'pool/other'}]}]}}
        result = project(cfg, [{'id':'a','context_length':272000,'max_context_length':872000,'max_completion_tokens':128000}],
                         [{'id':'other','context_length':1000000,'supported_endpoints':['/chat/completions'],'secret':'never-export'}, {'id':'unconfigured'}])
        self.assertEqual(result,{'codex/a':{'context_length':272000,'max_completion_tokens':128000},
                                 'pool/other':{'context_length':1000000,'supported_endpoints':['/chat/completions']}})
        self.assertNotIn('never-export',json.dumps(result))
        with self.assertRaises(ValueError):project(cfg,[],[])
