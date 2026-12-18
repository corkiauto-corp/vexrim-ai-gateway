"""Read-only capability projection, not an inventory or authorization endpoint.
Run on the gateway host as an operator. Output contains no account information.
"""
import json
import sys
import urllib.request
from pathlib import Path

import yaml

ROOT = Path('/opt/vexrim-ai-gateway')
COMMANDCODE = 'https://api.commandcode.ai/provider/v1'
CODEX = 'http://127.0.0.1:18318/v8/management/routing/model-definitions/codex'


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def get(url, auth=None):
    request = urllib.request.Request(url, headers={'User-Agent': 'VexrimGatewayCatalog/1.0', 'Accept': 'application/json'})
    if auth:
        if url != CODEX:
            raise ValueError('Management authentication only on local CPA')
        request.add_header('Authorization', 'Bearer ' + auth)
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with client.open(request, timeout=12) as response:
        return json.loads(response.read(4194304))


def project(cfg, codex, commandcode):
    result = {}

    def bind(entries, definitions):
        by_name = {r['id']: r for r in definitions}
        for entry in entries:
            alias = entry.get('alias') or entry['name']
            row = by_name.get(entry['name'])
            if not row or alias in result:
                raise ValueError('Missing or ambiguous upstream declaration')
            fields = {field: row[field] for field in ('context_length', 'max_completion_tokens')
                      if type(row.get(field)) is int and row[field] > 0}
            if 'supported_endpoints' in row:
                endpoints = row['supported_endpoints']
                if not isinstance(endpoints, list):
                    raise ValueError('Invalid endpoints')
                fields['supported_endpoints'] = [path for path in endpoints if path in
                                                 ('/chat/completions', '/responses', '/messages', '/images/generations')]
            if fields:
                result[alias] = fields

    bind(cfg.get('oauth', {}).get('model-alias', {}).get('codex', []), codex)
    for provider in cfg.get('api-keys', {}).get('openai-compatibility', []):
        if not provider.get('disabled') and provider.get('base-url', '').rstrip('/') == COMMANDCODE:
            bind(provider.get('models', []), commandcode)
    if not result:
        raise ValueError('Empty projection')
    return result


def main():
    cfg = yaml.safe_load((ROOT / 'compose-current/config/config.yaml').read_bytes())
    admin = json.loads((ROOT / 'credentials.json').read_bytes())['management_key']
    models = project(cfg, get(CODEX, admin)['models'], get(COMMANDCODE + '/models')['data'])
    # Only clients which require both fields use these compatibility values.
    # They are not vendor limits and never override a known capability.
    print(json.dumps({'version': 1, 'models': models,
                      'legacyDefaults': {'contextWindow': 32768, 'maxTokens': 4096}},
                     sort_keys=True, separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        sys.exit('Capability export failed ({}); keep prior snapshot'.format(type(error).__name__))
