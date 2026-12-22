"""A sleeping Render service should not look like a dead one.

The first /voice/token after the backend has spun down fails at the network
level, which used to end the conversation before it began. The page should
say it is waking the assistant and keep asking until the service answers.
"""
import asyncio, sys, json
sys.path.insert(0, '/home/claude/tests')
from voice_ui import MOCK_SDK, new_page, st
from playwright.async_api import async_playwright

O = '/home/claude/tests/shots/'


def sleeping_backend(state):
    """Refuse the first `asleep` token requests outright, as a cold Render does."""
    async def handler(route):
        r = route.request
        u = r.url
        path = u.split('onrender.com')[-1] if 'onrender.com' in u else u.split('127.0.0.1:8000')[-1]
        cors = {'access-control-allow-origin': '*', 'access-control-allow-headers': '*'}
        if r.method == 'OPTIONS':
            return await route.fulfill(status=204, headers=cors)
        if path.startswith('/voice/health'):
            state['pokes'] = state.get('pokes', 0) + 1
            if state.get('pokes', 0) <= state.get('asleep', 0):
                return await route.abort()
            return await route.fulfill(json={'enabled': True, 'session_seconds': 180}, headers=cors)
        if path.startswith('/voice/token'):
            state.setdefault('tries', []).append(1)
            if len(state['tries']) <= state.get('asleep', 0):
                return await route.abort()          # connection refused, as when asleep
            return await route.fulfill(json={
                'token': 'auth_tokens/T1', 'model': 'gemini-3.8-live', 'voice': 'Aoede',
                'api_version': 'v1alpha', 'instruction': 'INSTR', 'tools': [{'name': 'search_portfolio'}],
                'language_code': 'en-US', 'session_seconds': 180}, headers=cors)
        if path.startswith('/voice/search'):
            return await route.fulfill(json={'result': '[Experience] Migrated 600 SSRS reports.'}, headers=cors)
        for p in ('/voice/log', '/voice/done'):
            if path.startswith(p):
                return await route.fulfill(json={'ok': True}, headers=cors)
        return await route.continue_()
    return handler


async def page_on(b, state):
    ctx = await b.new_context(viewport={'width': 1366, 'height': 900}, permissions=['microphone'])
    pg = await ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.errs = errs
    await pg.route('**/fonts.googleapis.com/**', lambda r: r.abort())
    await pg.route('**/fonts.gstatic.com/**', lambda r: r.abort())
    await pg.route('https://esm.run/**', lambda r: r.fulfill(
        body=MOCK_SDK, content_type='application/javascript', headers={'access-control-allow-origin': '*'}))
    await pg.route('**/myhome-zb8s.onrender.com/**', sleeping_backend(state))
    await pg.route('http://127.0.0.1:8000/**', sleeping_backend(state))
    await pg.add_init_script("try{sessionStorage.setItem('mh-intro-seen','1')}catch(e){}")
    await pg.goto('http://localhost:5500/#talk', wait_until='domcontentloaded')
    await pg.wait_for_timeout(800)
    return ctx, pg


async def status(pg):
    return await pg.evaluate("(document.getElementById('talkStatus')||{}).textContent||''")


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=[
            '--no-sandbox', '--use-fake-ui-for-media-stream',
            '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'])

        # ---- 1. two refusals, then the service is up: the call should start anyway
        S = {'asleep': 2}
        ctx, pg = await page_on(b, S)
        await pg.click('#talkOrb')
        await pg.wait_for_timeout(1200)
        said_waking = 'Waking' in (await status(pg))
        print('1. after first refusal  state:', await st(pg), '| status:', repr(await status(pg)))
        for _ in range(26):                      # 3s + 6s of waiting, plus slack
            await pg.wait_for_timeout(500)
            if await st(pg) in ('listening', 'speaking'):
                break
        print('   token attempts:', len(S.get('tries', [])), '| final state:', await st(pg))
        print('   told the visitor it was waking:', said_waking)
        await pg.screenshot(path=O + 'cold_start_recovered.png')
        assert said_waking, 'the visitor was never told the service was waking up'
        assert len(S.get('tries', [])) == 3, 'should have asked three times'
        assert await st(pg) in ('listening', 'speaking'), 'never recovered'
        assert not pg.errs, pg.errs
        await ctx.close()

        # ---- 2. the page wakes the backend when the Talk page opens, before any tap
        S2 = {'asleep': 0}
        ctx2, pg2 = await page_on(b, S2)
        print('2. health pinged on arrival:', S2.get('pokes', 0))
        assert S2.get('pokes', 0) >= 1, 'nothing woke the backend before the tap'
        await ctx2.close()

        # ---- 3. the give-up message names waking, not a flat failure
        src = open('/home/claude/myhomeportfolio/JS_Files/voice.js', encoding='utf-8').read()
        assert "still be waking up" in src, 'no distinct message for an unreachable backend'
        print('3. unreachable-backend message present:', True)

        await b.close()
        print('\nall cold-start checks passed')

asyncio.run(main())
