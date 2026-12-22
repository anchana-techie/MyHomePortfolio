import asyncio
from playwright.async_api import async_playwright
O='/home/claude/tests/shots/'
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        ctx=await b.new_context(viewport={'width':1366,'height':1000}, device_scale_factor=2)
        pg=await ctx.new_page()
        await pg.route('**/fonts.gstatic.com/**', lambda r: r.abort())
        await pg.add_init_script("try{sessionStorage.setItem('mh-intro-seen','1')}catch(e){}")
        await pg.add_init_script("try{localStorage.setItem('theme','dark')}catch(e){}")
        await pg.goto('http://localhost:5500/', wait_until='domcontentloaded')
        await pg.wait_for_timeout(2000)
        el=await pg.query_selector('.id-badge')
        await el.screenshot(path=O+'badge_front_full.png', animations='disabled')
        # flip it
        await pg.click('.id-badge'); await pg.wait_for_timeout(1100)
        info=await pg.evaluate("""(()=>{const bk=document.querySelector('.id-back'), bd=document.querySelector('.id-badge');
           const r=bk.getBoundingClientRect(), br=bd.getBoundingClientRect();
           return {flipped: bd.classList.contains('is-flipped'),
                   back:[Math.round(r.width),Math.round(r.height)], badge:[Math.round(br.width),Math.round(br.height)],
                   backScroll:[bk.scrollWidth, bk.scrollHeight], clipped: bk.scrollHeight > Math.round(r.height)+1};})()""")
        print('flip:', info)
        await el.screenshot(path=O+'badge_back_full.png', animations='disabled')
        assert info['flipped'], 'badge did not flip'
        assert not info['clipped'], 'back face content is being cut off: %s' % info
        assert abs(info['back'][1]-info['badge'][1])<=2, 'back face no longer covers the card'
        print('flip intact, back face fits')
        await b.close()
asyncio.run(main())
