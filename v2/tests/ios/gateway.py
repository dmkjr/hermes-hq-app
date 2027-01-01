"""Use the public HQ onboarding and Sessions fixtures with fictional studio chats."""
import json
import os
import runpy
import threading
import time
from urllib.parse import urlparse, parse_qs

onboarding = runpy.run_path('windows/ci/fixtures/onboarding-gateway.py')
sessions = runpy.run_path('windows/ci/fixtures/sessions-gateway.py')
pages = runpy.run_path('windows/ci/fixtures/pages-fixture-gateway.py')
pages['reseed']()
if os.path.isfile('UITests/task-watcher.txt'):
    task = pages['TASKS']['t_cleaning']
    task.update(title='Review the studio proof', section='design', created_by='default')
    pages['TASKS'].clear()
    pages['TASKS'][task['id']] = task
    pages['TSTATE']['sections'] = [dict(id='design', name='Design', bot='ivy')]
work_routes = ('/api/plugins/kanban', pages['TASKS_ROUTE'], pages['GOALS_ROUTE'], '/api/cron/jobs')
settings = onboarding['settings']
seed = settings.seed
base_row = settings.session_row
base_resume = settings.resumed
base_rpc = settings.rpc
base_handler = settings.handler
name_chat = os.getenv('HQ_SIM_NAME_CHAT') == '1'
if name_chat:
    # An authority owns the stored ID, accepts request_id and rejects the legacy title RPC.
    settings.CONTRACT['session.create'].add('request_id')
    settings.runtime_id = lambda stored: stored
    base_send = settings.Client.send

    def send(self, value):
        event = value.get('params', {})
        if event.get('type') == 'gateway.ready':
            event['payload']['session_authority'] = True
        base_send(self, value)

    settings.Client.send = send

gbrain = os.getenv('HQ_SIM_GBRAIN') == '1'
knowledge_plugin = 'hermes-hq-gbrain'
knowledge_path = '/api/plugins/' + knowledge_plugin
knowledge_facts = []
knowledge_settings = dict(enabled=True, auto_recall=False, allow_writes=False)
knowledge_pages = [
    dict(slug='atlas/launch', title='Launch decision', source_id='studio', type='decision',
         snippet='The Atlas launch moves to May 21 to allow a week for packaging review.'),
    dict(slug='atlas/print', title='Print schedule', source_id='studio', type='note',
         snippet='The packaging proof arrives on May 14.'),
]


def seed_sessions(profiles):
    # A project's root is shared across bots, but Hermes returns its tree per profile.
    labels = {'studio': 'Studio renovation', 'brand': 'Brand refresh', 'trip': 'Summer trip'}
    profiles['ivy']['extra_chats'].clear()  # Replace the single sample session. Keep the Bot Chat.
    sessions['PROJECTS'].clear()
    sessions['SESSIONS'].clear()
    now = int(time.time())

    def add(sid, bot, project, title, minutes, question, reply, **flags):
        cwd = '/fixture'
        if project:
            cwd += '/' + project
            tree = sessions['PROJECTS'].setdefault(bot, [])
            node = next((item for item in tree if item['id'] == project), None)
            if node is None:
                node = {'id': project, 'label': labels[project], 'path': cwd, 'repos': [], 'sessionCount': 0}
                tree.append(node)
            node['sessionCount'] += 1
        messages = [{'role': 'user', 'content': question}, {'role': 'assistant', 'content': reply}]
        sessions['add_session'](sid, bot, title, messages, now - minutes * 60,
                                cwd=cwd, raw={'project_id': project}, **flags)
        profiles[bot]['extra_chats'].append(sessions['SESSIONS'][sid])

    if os.getenv('HQ_SIM_TILES') == '1':
        add('delivery', 'default', None, 'Project summary', 2,
            'Share this week’s summary.', 'MEDIA:/fixture/summary.tile.json')
    if os.getenv('HQ_SIM_PAGE_INPUTS') == 'toggle':
        add('brief', 'default', None, 'Studio brief', 2,
            'Share the studio brief.', 'MEDIA:/fixture/brief.json')
    add('finish', 'ivy', 'studio', 'Finish samples', 4,
        'Compare the hardware finishes for Friday.', 'Brushed or polished brass?')
    add('flights', 'research', 'trip', 'Flight options', 12,
        'Could you check nonstop flights for June?', 'I found three flights to Lisbon.')
    add('launch', 'notes', 'brand', 'Launch copy', 36,
        'Can we shorten the launch headline?', 'The shorter headline is ready.', unread=True)
    add('weekly', 'default', None, 'Weekly priorities', 70,
        'What matters most this week?', 'The sample review is first on Friday.', pinned=True)
    add('floor', 'ivy', 'studio', 'Floor plan', 103,
        'Where should visitors come in?', 'I marked the new entrance on the plan.', pinned=True)
    add('photos', 'research', 'studio', 'Reference photos', 1440,
        'Find examples of oak shelves.', 'I found three examples of oak shelving.')
    add('packing', 'notes', 'trip', 'Packing list', 1450,
        'Update the packing list.', 'I added a travel adapter and a notebook.')
    add('type', 'research', 'brand', 'Type samples', 4320,
        'Can I see both options together?', 'Here are the two typefaces side by side.')
    if os.getenv('HQ_SIM_SESSIONS') == '1':
        # One long, single-Bot project exercises scrolling past the old 15-row limit.
        labels['review'] = 'Design reviews'
        for index in range(24):
            add(f'review-{index}', 'default', 'review', f'Design review {index + 1}', 4500 + index,
                'Any changes?', 'The drawings are ready for review.')
    add('meeting', 'notes', None, 'Meeting notes', 4330,
        'Save the action items, please.', 'I saved Friday’s action items.')


connections = os.getenv('HQ_SIM_CONNECTIONS') == '1'
connector_catalog = connections or os.getenv('HQ_SIM_MORE') == '1'
connector_presets = ['linear', 'notion', 'slack', 'googlecalendar', 'googledrive', 'stripe_mcp', 'figma']
questions = os.getenv('HQ_SIM_QUESTIONS') == '1'
live_question = "How many samples?"
if connections:
    import importlib.util
    import threading
    from pathlib import Path
    from types import SimpleNamespace

    spec = importlib.util.spec_from_file_location('composio', 'scripts/fixtures/composio-mock.py')
    mock = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mock)
    mock.ARGS = SimpleNamespace(no_logo=set(), latency=0, slow_activate=0)
    # The app accepts only Composio's own addresses for a project.
    local_view = mock.Handler.session_view

    def session_view(self, sid):
        view = local_view(self, sid)
        view['mcp']['url'] = f'https://backend.composio.dev/tool_router/v3/{sid}/mcp'
        return view

    mock.Handler.session_view = session_view
    mock.reset()
    mock.ST['extra'] = 61  # More matches than the server's largest page.
    mock.ST['seed'] = [dict(toolkit='gmail'), dict(toolkit='github', status='EXPIRED')]
    local = mock.ThreadingHTTPServer(('127.0.0.1', 0), mock.Handler)
    threading.Thread(target=local.serve_forever, daemon=True).start()
    Path('UITests/composio.txt').write_text(f'http://127.0.0.1:{local.server_port}')


def studio():
    data = seed()
    if os.getenv('HQ_SIM_PARITY') == '1':
        import parity
        bot = data['profiles']['default']
        bot.update(display_name='Otto', description=parity.description)
        bot['ui_meta']['hermes-bots']['title'] = 'Otto'
        # The OpenClaw account uses Otto's built-in face. The same saved face
        # goes on Hermes' primary profile, whose internal ID is "default".
        bot['ui_meta']['dispatch-head'] = dict(v=6, theme='hq', seed=501755363, color='peach',
                                                form='hex', accentDot=True, tile='none')
        bot['chat']['messages'] = parity.messages()
        data['model'] = dict(provider='anthropic', model='claude-sonnet-4')
    if gbrain:
        data['profiles']['default']['chat']['messages'] = [
            dict(role='user', content='The Atlas demo starts at 10 AM Central on May 21.', timestamp=time.time()-2),
            dict(role='assistant', content='I’ll include the demo in the launch schedule.', timestamp=time.time()-1),
        ]
    if os.getenv('HQ_SIM_MEMO') == '1':
        now = time.time()
        data['profiles']['default']['chat']['messages'] = [
            dict(role='user', content='MEDIA:"/fixture/voice-memo-2.m4a"\n\nVoice memo transcript: (unavailable)\nMy backup choice.', timestamp=now-6),
            dict(role='assistant', content='I’ll keep it on the list.', timestamp=now-5),
            dict(role='user', content='MEDIA:"/fixture/voice-memo-3.m4a"', timestamp=now-4),
            dict(role='assistant', content='Could you repeat that?', timestamp=now-3),
            dict(role='user', content='MEDIA:"/fixture/voice-memo.wav"\n\nVoice memo transcript: I prefer the darker finish.\nCompare the two samples.', timestamp=now-2),
            dict(role='assistant', content='I’ll bring both samples on Friday.', timestamp=now-1),
        ]
    if os.getenv('HQ_SIM_FACES') == '1':
        # Exercise the unsaved profile default instead of the fixture's saved V1 round face.
        for key in ('ui_meta', 'revisions'):
            data['profiles']['default'][key].pop('dispatch-head', None)
    if questions:
        now = time.time()
        calls = [('finish', 'clarify', dict(question='Which finish?')),
                 ('visit', 'ask_to_act', dict(question='Schedule a visit?', choices=['Friday', 'Monday']))]
        data['profiles']['default']['chat']['messages'] = [
            dict(role='user', content='Review the studio plan.', timestamp=now - 4),
            dict(role='assistant', content='', timestamp=now - 3, tool_calls=[
                dict(id=key, type='function', function=dict(name=tool, arguments=json.dumps(args)))
                for key, tool, args in calls]),
            dict(role='tool', tool_call_id='finish', timestamp=now - 2, content=json.dumps(
                dict(outcome='timed_out', responses=[dict(question='Which finish?', status='unanswered')]))),
            dict(role='tool', tool_call_id='visit', timestamp=now - 1, content='ok'),
        ]
    if os.getenv('HQ_SIM_SETUP') in ('1', 'missing-model'):
        data['profiles']['default']['chat']['messages'].clear()
        data['runtime'] = {'ok': True}
        if os.getenv('HQ_SIM_SETUP') == 'missing-model':
            data['runtime'] = {'ok': False, 'error': 'Connect a provider to use this model.'}
    if connections:
        for servers in data['mcp'].values():
            for server in servers:
                if server['name'] == 'github':
                    server.update(_status='failed', _tools=0)
        if os.getenv('HQ_SIM_GATEWAY_KEY') == '1':
            server = next(s for s in data['mcp']['ivy'] if s['name'] == 'github')
            data['mcp']['ivy'].append(dict(server, name='composio', url=f'http://127.0.0.1:{local.server_port}',
                                         env=['COMPOSIO_API_KEY'], _status='connected'))
            data['env']['COMPOSIO_API_KEY'] = dict(value=mock.KEY)
            Path('UITests/gateway-key.txt').write_text('YES')
    data['profiles']['research']['chat']['messages'][1]['content'] = 'I found three new papers on architecture.'
    lines = (
        'Can we fit a studio visit in on Friday?',
        'Yes. Your flight gets in at 9 AM. The studio is a 20-minute train ride from the airport.',
        'How about an 11 AM visit?',
        'That leaves time for coffee and a walk along the river before the meeting.',
        'Perfect. What should I bring?',
        'Bring the finish samples and a copy of the new floor plan.',
    )
    messages = data['profiles']['ivy']['chat']['messages']
    for message, line in zip(messages, lines):
        message['content'] = line
    if os.getenv('HQ_SIM_TILES') == '1' or os.getenv('HQ_SIM_TOOLBARS') == '1':
        pins = []
        sources = [('Studio launch', '/fixture/studio.html'), ('New leads', '/fixture/leads.tile.json'),
                   ('Scheduled jobs', 'hq-live://jobs/00000000-0000-4000-a000-000000000000.tile.json')]
        if os.getenv('HQ_SIM_TILES') == '1':
            sources += [('Offline chart', '/fixture/offline.html'), ('Static chart', '/fixture/static.html'),
                        ('Studio trend', '/fixture/trend.html')]
        for name, path in sources:
            pins.append(dict(id='default\x1f' + path, kind='file', value=path, label=name, title=name,
                             profile='default', sessionId='', sessionTitle='', pinnedAt=time.time(),
                             size='medium' if name == 'Studio trend' else 'small', page='main'))
        key = 'hermes-hq-sync.pins'
        data['profiles']['default']['ui_meta'][key] = dict(v=1, at=int(time.time()*1000), by='HQ Bot',
            data=dict(pins=pins, pages=[dict(id='main', name='Main'),dict(id='files', name='Files')]))
        data['profiles']['default']['revisions'][key] = 1
    seed_sessions(data['profiles'])
    if os.getenv('HQ_SIM_SESSIONS') == 'bots':
        nine_bots(data)
    return data


def nine_bots(data):
    # Four more visible Bots beside the five above. Juno has no messages yet.
    now = int(time.time())
    said = dict(default=('The week is planned. Friday is clear after lunch.', 25), research=(None, 50), inbox=('Two letters need an answer today.', 8))
    more = dict(otto=('The print proof is ready to look at.', 2), wren=('I tidied the reading list.', 200),
                herald=('Tomorrow’s summary goes out at 8 AM.', 1500), juno=(None, 0))
    for index, name in enumerate(more):
        data['profiles'][name] = dict(display_name=name.capitalize(), description='Helps in the studio', ui_meta={}, revisions={},
                                      chat=None, avatar=None, extra_chats=[])
        for kind in ('skills', 'mcp'):
            data[kind][name] = json.loads(json.dumps(data[kind]['ivy']))
        if more[name][0]:
            data['profiles'][name]['chat'] = dict(id=f'20260301_09000{index}_bb00{index:02d}', title='Bot Chat', messages=[], started_at=now - 90000)
    for name, (text, minutes) in {**said, **more}.items():
        chat = data['profiles'][name]['chat']
        if chat:
            chat['last_active'] = now - minutes * 60
            if text:
                chat['messages'] = [dict(role='user', content='Any news?', timestamp=now - minutes * 60 - 30),
                                    dict(role='assistant', content=text, timestamp=now - minutes * 60)]


later_replies = threading.Lock()


def reply_later():
    # Two replies nobody has read. Only after the app's first look at the Bots: what is there then counts as seen.
    if not later_replies.acquire(blocking=False):
        return

    def write():
        with settings.LOCK:
            for name, text in dict(wren='The reading list is ready for you.', inbox='A third letter came in.').items():
                chat = settings.S['profiles'][name]['chat']
                chat['last_active'] = int(time.time())
                chat['messages'].append(dict(role='assistant', content=text, timestamp=chat['last_active']))
        settings.emit('', 'sessions.changed')

    timer = threading.Timer(5, write)
    timer.daemon = True
    timer.start()


def session_row(profile, chat):
    if chat['id'] in sessions['SESSIONS']:
        return sessions['session_row'](chat['id'])
    return base_row(profile, chat)


def resumed(profile, chat):
    result = base_resume(profile, chat)
    if os.path.isfile('UITests/usage-openrouter.txt'):
        result['info'].update(model='studio', provider='openrouter')
    if os.getenv('HQ_SIM_PARITY') == '1':
        result['info'].update(model='claude-sonnet-4', provider='anthropic')
    if name_chat:
        result['revision'] = chat.get('revision', 17)
    if os.getenv('HQ_SIM_THINKING') == '1':
        result['info'].update(model='gpt-5.5', provider='openai')
        result['usage'] = dict(context_used=24000, context_max=128000)
    if 'cwd' in chat:
        result['info']['cwd'] = chat['cwd']
    return result


base_stream = settings.stream_intro
helpers = {}


# A Bot asks for apps, and Hermes reports each step by operation id.
connect_card = os.path.isfile('UITests/connect-card.txt')
operation = {}


def connection(kind, **extra):
    stored = operation['stored']
    operation['seq'] += 1
    settings.emit(stored, kind, dict(op_id=operation['id'], seq=operation['seq'], deadline_at=time.time() + 600, timeout_seconds=600,
                                     targets=[dict(row) for row in operation['targets']], **extra))


def ask_for_apps(stored, targets):
    operation.update(stored=stored, id='op-' + str(len(targets)), seq=0, targets=[
        dict(dict(kind='connector', action='connect', state='pending'), **target) for target in targets])
    settings.emit(stored, 'message.start')
    settings.emit(stored, 'message.interim', dict(text='Let me check.'))
    connection('connection.request')


def settle(text):
    connection('connection.update', settled=True, settled_by='targets')
    settings.emit(operation['stored'], 'message.complete', dict(text=text, status='complete'))


def answer_connection(result):
    rows = {row['name']: row for row in operation['targets']}
    for answer in result.get('targets', []):
        row = rows[answer['name']]
        if answer['status'] == 'skipped':
            row['state'] = 'skipped'
        else:
            assert not row.get('required_env') or answer.get('env')
            row.update(state='initiated', connect_url=os.environ['HQ_FIXTURE_SIGN_IN'])
    if result.get('settled_by') == 'continue' or all(row['state'] == 'skipped' for row in rows.values()):
        return settle('Okay, I’ll leave that for now.')
    connection('connection.update', settled=False)


def finish_sign_in():
    # The person closed the sign-in page, so the account is ready.
    for row in operation['targets']:
        if row['state'] == 'initiated':
            row.update(state='connected', connect_url=None)
    if all(row['state'] in ('connected', 'skipped') for row in operation['targets']):
        return settle('You’re free from 1:30 to 4:00 on Friday.')
    connection('connection.update', settled=False)


def stream(name, chat, text, hold=None, n=0):
    if connect_card and text in ('Am I free on Friday?', 'Share the plan'):
        time.sleep(0.4)
        return ask_for_apps(chat['id'], [
            dict(name='googlecalendar', display='Google Calendar', description='See when you’re free'),
        ] if text == 'Am I free on Friday?' else [
            dict(name='slack', display='Slack', action='reconnect'),
            dict(name='notion', display='Notion', description='Read the plan'),
        ])
    if connect_card and text == 'Use my notes':
        time.sleep(0.4)
        settings.emit(chat['id'], 'message.start')
        settings.emit(chat['id'], 'message.complete', dict(
            text='Notion isn’t connected yet. [Connect Notion](https://connect.composio.dev/link/lk_fixture)', status='complete'))
        return
    if questions and text == 'Check delivery':
        stored = chat['id']
        time.sleep(0.4)
        settings.emit(stored, 'message.start')
        settings.emit(stored, 'message.interim', dict(text='Express arrives Friday. Standard costs less and arrives Monday.'))
        settings.emit(stored, 'clarify.request', dict(prompt_id='delivery', execution_generation=3,
                                                      question='Which one?', choices=['A', 'B']))
        return
    if questions and text == 'Check samples':
        stored = chat['id']
        time.sleep(0.4)
        settings.emit(stored, 'message.start')
        settings.emit(stored, 'tool.start', dict(tool_id='samples', name='clarify',
                                               args=dict(questions=[dict(question='Which wood?'), dict(question=live_question)])))
        settings.emit(stored, 'clarify.request', dict(prompt_id='quantity', execution_generation=2,
                                                      question=live_question, reason='The studio charges per sample for Friday’s review.', choices=['One', 'Two']))
        return
    if text != 'Check the studio plan':
        return base_stream(name, chat, text, hold, n)
    stored = chat['id']
    time.sleep(0.4)
    settings.emit(stored, 'message.start')
    start_helper(stored, 'layout', 'Check the floor plan for Friday’s studio visit')


def start_helper(stored, child, goal):
    data = dict(subagent_id=child, goal=goal, model='studio', task_count=1, task_index=0,
                status='running', started_at=time.time(), accepting_steer=True)
    helpers[settings.runtime_id(stored)] = (stored, data)
    settings.emit(stored, 'subagent.start', data)
    for index, (tool, preview) in enumerate([('read_file', 'floor-plan.md'), ('search_files', 'lighting'),
                                              ('read_file', 'sample-list.md')]):
        settings.emit(stored, 'subagent.tool', dict(data, tool_name=tool, tool_preview=preview, tool_count=index + 1))
    data.update(tool_count=3, last_tool='read_file')


# Returning to Favorites after a preference change must keep the same plan deadline.
plan_started = time.time()


def openai_plan():
    def reset(hours):
        return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(plan_started + hours * 3600))
    return dict(slug='openai', name='OpenAI', authenticated=True,
                usage=dict(windows=[dict(label='Session', used_percent=28, resets_at=reset(3)),
                                    dict(label='Weekly', used_percent=42, resets_at=reset(64))],
                           model_shares=[dict(model_id='studio-large', percent=65),
                                         dict(model_id='studio-mini', percent=35)]))


def rpc(method, params):
    if method == 'profiles.list' and os.getenv('HQ_SIM_SESSIONS') == 'bots':
        reply_later()
    # The Favorites card and chat sheet use the RPC equivalent of More's HTTP catalog.
    if method == 'model.options' and os.path.isfile('UITests/limits.txt'):
        return dict(provider='openai', providers=[openai_plan()])
    if method == 'session.account_usage' and os.path.isfile('UITests/usage-openrouter.txt'):
        with settings.LOCK:
            profile, chat = settings.find_chat(params.get('session_id'))
            if not chat or profile != params.get('profile', 'default'):
                raise settings.RPCFailure(4000, 'invalid_params')
        return dict(nous_route=False, lines=['Provider: openrouter', 'Credits balance: $12.34',
                                            'API key usage: $7.66 total • $0.20 today'])
    if os.getenv('HQ_SIM_DRAWER') == '1' and method == 'session.active_list':
        # The drawer shows primary chats only while they need attention.
        with settings.LOCK:
            bots = settings.S['profiles']
            return dict(sessions=[
                dict(session_key=bots['ivy']['chat']['id'], status='working'),
                dict(session_key=bots['research']['chat']['id'], status='waiting'),
                dict(session_key='finish', status='waiting'),
            ])
    if name_chat and method in ('session.title', 'session.mutate'):
        settings.record_write(method, params)
        if method == 'session.title':
            raise settings.RPCFailure(-32601, 'request_failed')
        with settings.LOCK:
            profile, chat = settings.find_chat(params.get('session_id'))
            if (not chat or chat['messages'] or profile != params.get('profile') or
                    params.get('expected_revision') != chat.get('revision', 17) or not params.get('request_id') or
                    params.get('operation') != 'rename' or params.get('payload') != {'title': 'Studio review'}):
                raise settings.RPCFailure(4000, 'invalid_params')
            chat.update(title=params['payload']['title'], revision=params['expected_revision'] + 1)
            return dict(session_id=chat['id'], title=chat['title'], revision=chat['revision'], operation='rename')
    if gbrain and (method == 'plugins.list' or (method == 'plugins.manage' and params.get('action') == 'list')):
        return dict(plugins=[dict(name=knowledge_plugin, key=knowledge_plugin, version='0.1.0-beta.3',
                                  source='git', status='enabled', enabled=True)])
    if os.getenv('HQ_SIM_UPDATES') == '1' and method == 'plugins.manage' and params.get('action') == 'list':
        names = ['experimental-calendar-integration', 'web-clipper', 'notes', 'weather', 'mail', 'tasks']
        return dict(plugins=[dict(name=name, key='catalog:' + name, version='1.4.0',
                                  source='catalog', status='enabled', catalog_name=name,
                                  catalog_version='1.5.0', update_available=True) for name in names])
    if os.getenv('HQ_SIM_THINKING') == '1':
        if method == 'config.set' and params.get('key') == 'model':
            assert params['value'] == 'claude-sonnet-5 --provider anthropic'
            if not params.get('confirm_expensive_model'):
                return dict(confirm_required=True, confirm_message='Switch this chat to Sonnet?')
            return dict(model='claude-sonnet-5', provider='anthropic', value=params['value'])
        if method == 'model.options':
            return dict(model='gpt-5.5', provider='openai', providers=[
                dict(slug='openai', name='OpenAI', models=['gpt-5.5', 'gpt-5.5-mini'], authenticated=True,
                     capabilities={'gpt-5.5': dict(reasoning=True, reasoning_efforts=['low', 'medium', 'high', 'xhigh'], fast=True)},
                     usage=dict(windows=[dict(label='Weekly', used_percent=28)])),
                dict(slug='anthropic', name='Anthropic', models=['claude-sonnet-5', 'claude-haiku-5'],
                     authenticated=True)])
        if method in ('session.context_breakdown', 'session.usage'):
            return dict(context_used=24000, context_max=128000)
    if connect_card and method in ('connection.respond', 'connectors.operation.wake'):
        settings.record_write(method, params)
        assert params['op_id'] == operation['id'] and params['owner']['type'] == 'session'
        step = finish_sign_in if method.endswith('wake') else lambda: answer_connection(params['result'])
        threading.Timer(0.3, step).start()
        return dict(status='ok', settled=False)
    if questions and method == 'clarify.respond':
        settings.record_write(method, params)
        _, chat = settings.find_chat(params['session_id'])
        def finish():
            stored = chat['id']
            settings.emit(stored, 'clarify.settled', dict(prompt_id=params['prompt_id']))
            if params['prompt_id'] == 'delivery':
                settings.emit(stored, 'message.complete', dict(text='One option arrives a day sooner.', status='complete'))
                return
            # A previous page is already saved. Only the newly dismissed question stays blank.
            result = dict(outcome='partial', responses=[
                dict(question='Which wood?', user_response='Walnut', status='answered'),
                dict(question=live_question, status='skipped'),
            ])
            settings.emit(stored, 'tool.complete', dict(tool_id='samples', name='clarify', result=result))
            settings.emit(stored, 'message.complete', dict(text='', status='complete'))
        threading.Timer(0.3, finish).start()
        return dict(status='ok')
    if method == 'process.list' and os.getenv('HQ_SIM_BACKGROUND') == '1':
        return dict(processes=[dict(session_id='lighting', status='running', pid=4211,
                                    command='# Render the lighting samples for Friday’s studio review\npython3 render.py',
                                    cwd='/fixture/studio', uptime_seconds=92,
                                    output_tail='\n'.join(f'Lighting sample {i} ready' for i in range(1, 17)))])
    if connector_catalog:
        if method == 'mcp.catalog':
            return dict(servers=[dict(name=app, transport='http', auth_type='oauth') for app in connector_presets])
        if method == 'connectors.list':
            return dict(available=True, connectors=[dict(connector='gmail', enabled=True, connected=True,
                                                         connection_status='active')])
        if method == 'connectors.catalog':
            return dict(connectors=[dict(slug='gmail', name='Gmail'), dict(slug='linear', name='Linear')])
        if method == 'connectors.accounts':
            return dict(accounts=[])
        if method == 'connectors.policy.get':
            return {}
    active = helpers.get(params.get('session_id'))
    if method == 'subagent.list':
        return {'subagents': [active[1]] if active else []}
    if active and params.get('subagent_id') == active[1]['subagent_id']:
        stored, data = active
        if method == 'subagent.tail':
            return {'available': True, 'text': 'Checking the display area by the window.'}
        if method == 'subagent.steer':
            return {'status': 'queued' if params['text'] == 'Start with lighting' else 'rejected'}
        if method == 'subagent.interrupt':
            del helpers[params['session_id']]
            settings.emit(stored, 'subagent.complete', dict(data, status='interrupted'))
            if data['subagent_id'] == 'layout':
                goal = ('Compare the finish samples in daylight and under the new studio lights. '
                        'Check the floor plan and recommend two places to set up the display before Friday’s review.')
                settings.emit(stored, 'tool.start', {'tool_id': 'delegate', 'name': 'delegate_task', 'args': {'tasks': [{'goal': goal}]}})
                start_helper(stored, 'finishes', goal)
            return {'found': True}
    if method == 'projects.tree':
        return sessions['tree'](params.get('profile') or 'default')
    return base_rpc(method, params)


def handler(gateway):
    # Borrow just the search and revision-checked session actions. The onboarding
    # handler still owns authentication, the socket and the original Bot Chats.
    route = sessions['handler'](gateway).route

    work = pages['handler'](gateway).route
    slow_usage = os.path.isfile('UITests/usage-placement.txt') and not (
        os.path.isfile('UITests/usage-empty.txt') or os.path.isfile('UITests/limits.txt'))
    trend_reads = []
    picker_started = threading.Event()
    release_picker = threading.Event()

    class Handler(base_handler(gateway)):
        def work_request(self, path):
            if self.authed(path):
                body = {} if self.command == 'GET' else self.body()
                self.reply(*(work(self, self.command, body) or (404, {'detail': 'Not found'})))

        def do_POST(self):
            path = urlparse(self.path).path
            if gbrain and path == knowledge_path + '/facts' and self.authed(path):
                body = self.body()
                if not body.get('fact') or body.get('visibility') not in ['private', 'world']:
                    return self.reply(400, dict(detail='Review the fact and choose visibility.'))
                row = dict(id=str(len(knowledge_facts) + 1), source_id='studio', entity='Atlas', kind='fact',
                           visibility=body['visibility'], fact=body['fact'])
                knowledge_facts.append(row)
                return self.reply(200, dict(ok=True, result=row))
            if path.startswith(work_routes):
                return self.work_request(path)
            return super().do_POST()

        def do_DELETE(self):
            path = urlparse(self.path).path
            if path.startswith(work_routes):
                return self.work_request(path)
            return self.reply(404, {'detail': 'Not found'})

        def do_GET(self):
            path = urlparse(self.path).path
            if path == '/api/cron/blueprints':
                return self.reply(200, dict(blueprints=[dict(key='orchard', title='Orchard report')]))
            if slow_usage and path == '/__usage/release':
                if not picker_started.wait(timeout=3):
                    return self.reply(409, dict(error='Picker did not start'))
                release_picker.set()
                return self.reply(200, dict(ok=True))
            if gbrain and path == '/api/dashboard/plugins' and self.authed(path):
                return self.reply(200, [dict(name=knowledge_plugin, label='GBrain', tab=dict(path='/gbrain'),
                                            has_api=True, entry='dist/index.js', source='git')])
            if gbrain and path.startswith(knowledge_path + '/') and self.authed(path):
                query = parse_qs(urlparse(self.path).query)
                if query.get('profile', ['default']) != ['default']:
                    return self.reply(403, dict(detail='Select the original Bot.'))
                part = path[len(knowledge_path):]
                if part == '/status':
                    return self.reply(200, dict(installed=True, ready=True, stats=dict(total_pages=2),
                        settings=knowledge_settings, supports_fact_corrections=True,
                        supports_ask=True, supports_private_facts=True, supports_brief=True))
                if part == '/pages':
                    return self.reply(200, dict(ok=True, pages=knowledge_pages))
                if part in ['/search', '/ask']:
                    return self.reply(200, dict(ok=True, results=knowledge_pages, facts=[]))
                if part == '/facts':
                    return self.reply(200, dict(ok=True, facts=knowledge_facts))
                for index, item in enumerate(knowledge_pages):
                    if part == '/pages/' + item['slug'] and query.get('source_id') == ['studio']:
                        brief = query.get('brief') == ['true']
                        return self.reply(200, dict(ok=True, **item, brief=brief, compiled_truth=item['snippet'],
                            neighbors=[] if brief else [knowledge_pages[1-index]], backlinks=[],
                            timeline=[] if brief else [dict(date='2026-05-02', text='Schedule approved.')]))
                return self.reply(404, dict(detail='Unknown GBrain route.'))
            if os.getenv('HQ_SIM_SESSIONS') == '1' and path in ('/api/fs/default-cwd', '/api/fs/list') and self.authed(path):
                if path == '/api/fs/default-cwd':
                    return self.reply(200, dict(cwd='/fixture'))
                folder = parse_qs(urlparse(self.path).query).get('path', [''])[0]
                if folder == '/fixture':
                    return self.reply(200, dict(entries=[
                        dict(name='.studio', path='/fixture/.studio', isDirectory=True),
                        dict(name='.env', path='/fixture/.env', isDirectory=False),
                    ]))
                if folder == '/fixture/.studio':
                    return self.reply(200, dict(entries=[]))
                return self.reply(200, dict(error='not-found'))
            if os.getenv('HQ_MAC_WORKSPACE_TOUR') == '1' and path in (
                    '/api/messaging/platforms', '/api/messaging/platforms/signature', '/api/webhooks') and self.authed(path):
                if path == '/api/webhooks':
                    return self.reply(200, dict(enabled=False, subscriptions=[]))
                return self.reply(200, dict(platforms=[], signature='sample'))
            if os.getenv('HQ_SIM_UPDATES') == '1' and path == '/api/hermes/update/check' and self.authed(path):
                return self.reply(200, dict(update_available=True, can_apply=True, install_method='git',
                                            current_version='0.21.5', source_version='0.21.6', behind=1))
            if os.getenv('HQ_SIM_PARITY') == '1' and path == '/api/model/options' and self.authed(path):
                return self.reply(200, dict(provider='anthropic', model='claude-sonnet-4', providers=[
                    dict(slug='anthropic', name='Anthropic', authenticated=True,
                         models=['claude-sonnet-4', 'claude-haiku-4', 'claude-opus-4']),
                    dict(slug='openai', name='OpenAI', authenticated=True, models=['gpt-5', 'gpt-5-mini']),
                    dict(slug='ollama', name='Ollama', authenticated=True, models=['llama-local'])]))
            if os.getenv('HQ_SIM_MORE') == '1' and path == '/api/model/options' and self.authed(path):
                if os.path.isfile('UITests/usage-openrouter.txt'):
                    return self.reply(200, dict(provider='openrouter', providers=[
                        dict(slug='openrouter', name='OpenRouter', authenticated=True, models=['studio'])]))
                if os.path.isfile('UITests/usage-empty.txt'):
                    return self.reply(200, dict(provider='ollama', providers=[
                        dict(slug='ollama', name='Ollama', authenticated=True, models=['llama-local'])]))
                query = parse_qs(urlparse(self.path).query)
                def reset(hours):
                    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() + hours * 3600))
                if query.get('picker_usage') == ['1']:
                    if slow_usage:
                        picker_started.set()
                        if not release_picker.wait(timeout=25):
                            return self.reply(504, dict(error='Test did not release the picker'))
                    return self.reply(200, dict(providers=[
                        dict(slug='google', name='Google', models=[],
                             usage=dict(on_demand=True, display_mode='persistent', precision=1,
                                        summary_label='Monthly allowance',
                                        windows=[dict(label='Monthly allowance', used_percent=39.4, resets_at=reset(120))]))
                    ]))
                return self.reply(200, dict(provider='openai', providers=[
                    dict(slug='anthropic', name='Anthropic', authenticated=True, models=['demo'],
                         usage=None if slow_usage and not release_picker.is_set() else dict(windows=[],
                                    last_known=dict(as_of=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime(time.time() - 180)),
                                                    expires_at=reset(4), reason='throttled', retry_at=reset(0.2),
                                                    windows=[dict(label='Weekly', used_percent=81)]))),
                    # Codex can warm in the background. Claude stays unavailable until the next refresh.
                    dict(slug='openai-codex', name='Codex', authenticated=slow_usage, models=['demo'],
                         usage=dict(windows=[dict(label='Session', used_percent=37, resets_at=reset(2))])
                         if picker_started.is_set() else None),
                    openai_plan(),
                    dict(slug='google', name='Google', authenticated=True,
                         usage=dict(on_demand=True, display_mode='persistent', precision=1,
                                    summary_label='Monthly allowance')),
                    dict(slug='ollama', name='Ollama', authenticated=False)
                ]))
            if connector_catalog and path == '/api/mcp/catalog' and self.authed(path):
                return self.reply(200, dict(entries=[dict(name=app, transport='http', auth_type='oauth')
                    for app in connector_presets]))
            if os.getenv('HQ_SIM_TILES') == '1' and path == '/api/analytics/usage' and self.authed(path):
                return self.reply(200, dict(period_days=7, totals=dict(total_input=2500,total_output=700,total_sessions=5),
                    daily=[dict(day="2026-12-01",input_tokens=500),dict(day="2026-12-02",input_tokens=2000)]))
            if os.getenv('HQ_SIM_PAGE_INPUTS') == 'toggle' and path == '/api/fs/download' and self.authed(path):
                if parse_qs(urlparse(self.path).query).get('path') == ['/fixture/brief.json']:
                    return self.reply(200, dict(title='Studio visit', day='Friday'))
            if os.getenv('HQ_SIM_TILES') == '1' and path == '/api/fs/download' and self.authed(path):
                name = parse_qs(urlparse(self.path).query).get('path', [''])[0]
                print('Tile fixture request', name, flush=True)
                if name == '/fixture/summary.tile.json':
                    return self.reply(200, dict(kind='metric', title='Open projects', value='12'))
                if name == '/fixture/leads.tile.json':
                    return self.reply(200, dict(kind='trend',title='New leads',value='148',points=[13,16,14,24,21,28],change='+12%',tone='good'))
                if name == '/fixture/studio.html':
                    report = dict(cards=[
                        dict(kind='progress',title='Launch checklist',value=18,max=25,shape='ring'),
                        dict(kind='chart',title='Weekly signups',points=[4,8,3,12,9],labels=['M','T','W','T','F']),
                        dict(kind='list', title='Studio mail', selection='email', mailbox='studio@example.test', items=[
                            dict(id='studio-111', label='Mira', value='Print proofs'),
                            dict(id='studio-222', label='Noah', value='Studio visit'),
                            dict(id='studio-333', label='Ivy', value='Launch plan')]),
                        dict(kind='text',title='Briefing',text='Design review is on Friday.')],source='Studio')
                    raw = ('<script type="application/json" id="hq-tile">' + json.dumps(report) + '</script>').encode()
                elif name == '/fixture/offline.html':
                    raw = (b'<title>Offline chart</title><style>body{margin:0;background:#222;color:white}'
                           b'@media(min-aspect-ratio: 9/10) and (max-aspect-ratio: 11/10){body.safe{background:#ff7300}body.saved{background:#9834f5}}'
                           b'</style><main>Loading...</main><script>document.querySelector("main").textContent='
                           b'"Chart ready " + typeof window.hermes; if(!window.hermes && !window.hq && !window.RTCPeerConnection)document.body.className="safe";'
                           b'document.querySelector("main").onclick=()=>document.body.className="saved"</script>')
                elif name == '/fixture/trend.html':
                    if not trend_reads:
                        trend_reads.append(time.monotonic())
                    first = trend_reads[0]
                    color = '#16c290' if time.monotonic() - first >= 22 else '#236ff0'
                    raw = (b'<title>Studio trend</title><meta name="hq-tile-refresh" content="30">'
                           b'<main></main><script type="application/json" id="data">{"points":[1,9,2,6,4,8],"color":"'
                           + color.encode() + b'"}</script><script>'
                           b'const d=JSON.parse(document.getElementById("data").textContent);'
                           b'if(innerWidth>innerHeight*1.5){document.body.style.background=d.color;}'
                           b'document.querySelector("main").textContent="Studio trend " + d.points.join(" / ");</script>')
                elif name == '/fixture/static.html':
                    raw = (b'<body style="background:#f020bb;color:black"><h1>Orders 42</h1>'
                           b'<p data-hq-field="label"></p><script type="application/json">{"label":"Totals 37"}</script></body>')
                else:
                    raw = None
                if raw is not None:
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/html')
                    self.send_header('Content-Length', str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                    return
            if path.startswith(work_routes):
                return self.work_request(path)
            if path != '/api/sessions/search' and not (
                path.startswith('/api/sessions/') and path.endswith('/mutation-snapshot')
            ):
                return super().do_GET()
            if self.authed(path):
                self.reply(*route(self, 'GET', {}))

        def do_PATCH(self):
            path = urlparse(self.path).path
            if gbrain and path.startswith(knowledge_path + '/') and self.authed(path):
                body = self.body()
                if path == knowledge_path + '/settings' and set(body) == {'auto_recall'}:
                    knowledge_settings.update(body)
                    return self.reply(200, dict(settings=knowledge_settings))
                for row in knowledge_facts:
                    if path == knowledge_path + '/facts/' + row['id'] and body.get('fact') and all(
                            row[key] == body.get(key) for key in ('entity', 'source_id', 'visibility', 'kind')):
                        row['fact'] = body['fact']
                        return self.reply(200, dict(ok=True, result=row))
                return self.reply(409, dict(detail='Check the original fact.'))
            if path.startswith(work_routes):
                return self.work_request(path)
            if not path.startswith('/api/sessions/'):
                return self.reply(404, {'detail': 'Not found'})
            if self.authed(path):
                self.reply(*route(self, 'PATCH', self.body()))

    return Handler


settings.seed = studio
settings.session_row = session_row
settings.resumed = resumed
settings.rpc = rpc
settings.stream_intro = stream
settings.handler = handler
onboarding['START']['release_date'] = '2026.12.12'
onboarding['reset']()
settings.main()
