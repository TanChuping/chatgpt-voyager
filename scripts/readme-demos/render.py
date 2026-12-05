"""Capture UI states in an offline, disposable extension profile. No recording."""
import argparse
import importlib
import json
import subprocess
import os
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
WORK = ROOT / '.harness-tmp' / 'readme-demos'
EXT = ROOT / 'dist_chrome'
URL = 'https://chatgpt.com/c/12345678-0000-4000-8000-000000000001'
SCENES = ('folders','timeline','highlights','favorites','export','formula')
CLIP = """() => {
  const put=t=>{document.documentElement.dataset.demoClipboard=t};
  Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
    writeText:async t=>put(t), readText:async()=>document.documentElement.dataset.demoClipboard,
    write:async items=>{for(const i of items)if(i.types.includes('text/plain'))put(await (await i.getType('text/plain')).text())}
  }});
}"""

def capture(name):
    scene=importlib.import_module(name)
    html=(HERE/'fixture.html').read_text(encoding='utf8')
    if hasattr(scene,'prepare'):html=scene.prepare(html)
    icons=subprocess.check_output(['node',str(HERE/'icons.cjs')],cwd=ROOT).decode()
    html=html.replace('__DEMO_ICONS__',icons)
    out=WORK/name
    out.mkdir(parents=True,exist_ok=True)
    frames=[]
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp, sync_playwright() as pw:
        ctx=pw.chromium.launch_persistent_context(tmp,channel=os.getenv('DEMO_CHANNEL','msedge'),
          headless=True,ignore_default_args=['--disable-extensions'],
          args=['--disable-extensions-except='+str(EXT),'--load-extension='+str(EXT),
                '--host-resolver-rules=MAP * ~NOTFOUND','--proxy-server=127.0.0.1:9'],
          viewport={'width':1440,'height':810},device_scale_factor=2,locale='zh-CN',color_scheme='light')
        try:
            worker=(ctx.service_workers or [ctx.wait_for_event('serviceworker',timeout=12000)])[0]
            worker.evaluate('settings=>chrome.storage.sync.set(settings)',dict({
                'language':'zh','gvQuoteReplyEnabled':False,'gptTimelineEnabled':name in ('timeline','favorites'),
                'gptFolderEnabled':name=='folders','textHighlightsEnabled':name=='highlights',
            },**getattr(scene,'SETTINGS',{})))
            worker.evaluate("chrome.storage.local.set({language:'zh'})")
            def route(r):
                if r.request.is_navigation_request() and r.request.url.split('?')[0]==URL:
                    r.fulfill(status=200,content_type='text/html; charset=utf-8',body=html)
                else:r.abort()
            ctx.route('https://**/*', route)
            page=ctx.new_page()
            page.set_default_timeout(7000)
            page.add_init_script('('+CLIP+')()')
            if hasattr(scene,'setup'):scene.setup(worker,page)
            page.goto(URL)
            worker.evaluate("async()=>{const tabs=await chrome.tabs.query({url:'https://chatgpt.com/*'});await chrome.scripting.executeScript({target:{tabId:tabs[0].id},func:"+CLIP+"})}")
            page.wait_for_timeout(1250)
            def shot(focus=(720,405,1),cursor=(460,300),hold=.7,move=.65,click=False):
                path=f'{len(frames):02}.png'
                page.screenshot(path=str(out/path),caret='hide',animations='allow')
                frames.append(dict(path=path,focus=focus,cursor=cursor,hold=hold,move=move,click=click))
            scene.run(page,shot)
            assert frames
            (out/'shots.json').write_text(json.dumps(frames,indent=2),encoding='utf8')
            print(name,len(frames),'states',flush=True)
        finally:ctx.close()

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('scene',choices=SCENES)
    parser.add_argument('--capture-only',action='store_true')
    parser.add_argument('--encode-only',action='store_true')
    args=parser.parse_args()
    if not args.encode_only:capture(args.scene)
    if not args.capture_only:
        from encode import encode
        encode(args.scene)
