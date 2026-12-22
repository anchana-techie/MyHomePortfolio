import asyncio, sys
from PIL import Image
from playwright.async_api import async_playwright
O='/home/claude/tests/shots/'
REPO='/home/claude/myhomeportfolio/'
async def shot(b, tag, img_path, width=1366):
    ctx=await b.new_context(viewport={'width':width,'height':950}, device_scale_factor=2)
    pg=await ctx.new_page()
    await pg.route('**/fonts.gstatic.com/**', lambda r: r.abort())
    await pg.route('**/Images/Anchu-2026.jpg*', lambda r: r.fulfill(path=img_path, content_type='image/jpeg', headers={'cache-control':'no-store'}))
    await pg.add_init_script("try{sessionStorage.setItem('mh-intro-seen','1')}catch(e){}")
    await pg.add_init_script("try{localStorage.setItem('theme','dark')}catch(e){}")
    await pg.goto('http://localhost:5500/', wait_until='domcontentloaded')
    await pg.wait_for_timeout(1900)
    await pg.add_style_tag(content='*,*::before,*::after{animation:none !important;transition:none !important}')
    await pg.wait_for_timeout(250)
    info=await pg.evaluate("""(()=>{const i=document.getElementById('heroPhoto');const r=i.getBoundingClientRect();
      const p=i.parentElement.getBoundingClientRect();
      return {nat:[i.naturalWidth,i.naturalHeight], img:[Math.round(r.width),Math.round(r.height)],
              frame:[Math.round(p.width),Math.round(p.height)],
              overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
              scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth};})()""")
    el=await pg.query_selector('.id-card') or await pg.query_selector('.id-photo')
    await el.screenshot(path=O+f'badge_{tag}.png', animations='disabled')
    print(tag, info)
    await ctx.close()
    return info
async def main():
    # a deliberately wider image, to prove the frame follows it
    im=Image.open(REPO+'Images/Anchu-2026.jpg'); w,h=im.size
    im.crop((0, int(h*0.18), w, int(h*0.18)+int(w*0.62))).save('/tmp/wide.jpg', quality=88)
    im.resize((w, int(w*1.6)), Image.LANCZOS).save('/tmp/tall.jpg', quality=88)
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        a=await shot(b,'portrait', REPO+'Images/Anchu-2026.jpg')
        c=await shot(b,'wide', '/tmp/wide.jpg')
        t=await shot(b,'tall', '/tmp/tall.jpg')
        n=await shot(b,'narrow', REPO+'Images/Anchu-2026.jpg', width=430)
        await b.close()
        ra=a['img'][0]/a['img'][1]; rb=c['img'][0]/c['img'][1]
        print('\nportrait ratio %.2f vs source %.2f' % (ra, a['nat'][0]/a['nat'][1]))
        print('wide ratio     %.2f vs source %.2f' % (rb, c['nat'][0]/c['nat'][1]))
        assert abs(ra - a['nat'][0]/a['nat'][1]) < 0.03, 'portrait is still being cropped'
        assert abs(rb - c['nat'][0]/c['nat'][1]) < 0.03, 'wide image is still being cropped'
        assert not n['overflowX'], 'page scrolls sideways at 430px: %s vs %s' % (n['scrollW'], n['clientW'])
        rt=t['img'][0]/t['img'][1]
        assert abs(rt - t['nat'][0]/t['nat'][1]) < 0.03, 'tall image is cropped'
        for tag,d in (('portrait',a),('wide',c),('tall',t)):
            assert abs(d['frame'][1] - (d['img'][1]+2)) <= 3, tag+' frame does not hug its photo: '+str(d)
        print('frame follows the image at every shape, no sideways scroll at 430px')
asyncio.run(main())
