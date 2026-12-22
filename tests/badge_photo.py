import asyncio, sys
sys.path.insert(0,'/home/claude/tests')
from playwright.async_api import async_playwright
O='/home/claude/tests/shots/'
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        for theme in ('dark','light'):
            ctx=await b.new_context(viewport={'width':1366,'height':900}, device_scale_factor=2)
            pg=await ctx.new_page()
            await pg.route('**/fonts.gstatic.com/**', lambda r: r.abort())
            await pg.route('**/Images/Anchu-2026.jpg*', lambda r: r.fulfill(
                path='/home/claude/myhomeportfolio/Images/Anchu-2026.jpg',
                content_type='image/jpeg', headers={'cache-control':'no-store'}))
            await pg.add_init_script("try{sessionStorage.setItem('mh-intro-seen','1')}catch(e){}")
            await pg.add_init_script(f"try{{localStorage.setItem('theme','{theme}')}}catch(e){{}}")
            await pg.goto('http://localhost:5500/', wait_until='domcontentloaded')
            await pg.wait_for_timeout(1800)
            await pg.evaluate("const i=document.getElementById('heroPhoto'); if(i) i.src=i.getAttribute('src').split('?')[0]+'?cb='+Date.now();")
            await pg.wait_for_timeout(900)
            info=await pg.evaluate("(()=>{const i=document.getElementById('heroPhoto');if(!i)return null;const r=i.getBoundingClientRect();return {src:i.getAttribute('src'),w:i.naturalWidth,h:i.naturalHeight,box:[Math.round(r.width),Math.round(r.height)],shown:r.width>0}})()")
            print(theme, info)
            assert info and info['shown'], 'the badge photo did not render'
            assert info['nat'][0] >= 500 and info['nat'][0] == info['nat'][1], 'badge photo should be a square at least 500px'
            assert 'Anchu-2026' in info['src'], 'badge is not pointing at the current photo'
            await pg.add_style_tag(content='*,*::before,*::after{animation:none !important;transition:none !important}')
            await pg.wait_for_timeout(300)
            wrap=await pg.query_selector('.id-photo')
            if wrap: await wrap.screenshot(path=O+f'hero_{theme}.png', animations='disabled')
            await ctx.close()
        await b.close()
asyncio.run(main())
