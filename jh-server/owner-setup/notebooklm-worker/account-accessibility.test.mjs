import test from 'node:test';
import assert from 'node:assert/strict';
import {activeAccount} from './session.mjs';

const owner='owner@example.test';
const other='other@example.test';
const runBrowser=process.env.CI==='true'||!!process.env.CHROME_BIN;

test('active account proof accepts the observed two-reference Gemini link and the original NotebookLM button',
  {skip:!runBrowser?'Actual Chromium NOT_RUN locally; required in CI':false,timeout:90000},async()=>{
  const {chromium}=await import('playwright');
  const browser=await chromium.launch({headless:true,
    ...(process.env.CHROME_BIN?{executablePath:process.env.CHROME_BIN}:{channel:'chrome'}),
    args:['--disable-background-networking','--disable-component-update']});
  try{
    const context=await browser.newContext();
    await context.route('**/*',route=>route.abort());
    const page=await context.newPage();
    const set=html=>page.setContent(html,{waitUntil:'domcontentloaded'});
    const link=(first,second,attrs='',inside='Account')=>
      '<span id="name">'+first+'</span><span id="identity">'+second+'</span>'+
      '<a href="#" aria-labelledby="name identity" '+attrs+'>'+inside+'</a>';
    await set('<button aria-label="Google Account: Synthetic Owner ('+owner+')">Account</button>');
    await activeAccount(page,owner);
    await set('<button aria-label="Google 계정: Synthetic Owner ('+owner+')">Account</button>');
    await activeAccount(page,owner);
    // A title-only account link still needs a visible rendered box, as an
    // icon-only real Google account link does. No inner text can replace title.
    await set('<a href="#" style="display:inline-block;width:32px;height:32px" title="Google Account: Synthetic Owner ('+owner+')"></a>');
    await activeAccount(page,owner);
    await set(link('Google Account: Synthetic Owner','('+owner+')'));
    const control=page.getByRole('link',{name:/^Google Account:/});
    assert.equal(await control.getAttribute('aria-label'),null);
    assert.equal(await control.getAttribute('title'),null);
    assert.equal(await control.count(),1);
    await activeAccount(page,owner);
    await set(link('Google 계정: Synthetic Owner','('+owner.toUpperCase()+')'));
    await activeAccount(page,owner);
    // Hidden IDREF text participates in the accessible name; it is not a
    // separate visible account menu entry or arbitrary page-wide text.
    await set('<span id="name" hidden>Google Account: Synthetic Owner</span>'+
      '<span id="identity" hidden>('+owner+')</span><a href="#" aria-labelledby="name identity">Account</a>');
    await activeAccount(page,owner);

    const denied=[
      ['wrong account',link('Google Account: Synthetic Other','('+other+')')],
      ['owner shown elsewhere only',link('Google Account: Synthetic Other','('+other+')')+
        '<p>Google Account: ('+owner+')</p>'],
      ['owner in unrelated inner text',link('Google Account: Synthetic Other','('+other+')','',owner)],
      ['two different accounts in references',link('Google Account: ('+other+')','('+owner+')')],
      ['plain address without exact parentheses',link('Google Account: Synthetic Owner',owner)],
      ['substring address',link('Google Account: Synthetic Owner','('+owner+'.invalid)')],
      ['conflicting aria-label',link('Google Account: Synthetic Owner','('+owner+')',
        'aria-label="Google Account: ('+other+')"')],
      ['conflicting title',link('Google Account: Synthetic Owner','('+owner+')',
        'title="Google Account: ('+other+')"')],
      ['unresolved IDREF','<span id="name">Google Account: ('+owner+')</span>'+
        '<a href="#" aria-labelledby="name missing">Account</a>'],
      ['repeated IDREF','<span id="name">Google Account: ('+owner+')</span>'+
        '<a href="#" aria-labelledby="name name">Account</a>'],
      ['duplicate DOM ID',link('Google Account: Synthetic Owner','('+owner+')')+
        '<span id="identity">('+other+')</span>'],
      ['malformed IDREF with legacy fallback','<a href="#" aria-labelledby=" " aria-label="Google Account: ('+
        owner+')">Account</a>'],
      ['legacy mixed account label','<button aria-label="Google Account: ('+owner+') ('+other+')">Account</button>']
    ];
    for(const [name,html] of denied){
      await set(html);
      await assert.rejects(activeAccount(page,owner),/owner_account_unverified/,name);
    }
    await set('<button aria-label="Google Account: ('+owner+')">One</button>'+
      '<button aria-label="Google Account: ('+other+')">Two</button>');
    await assert.rejects(activeAccount(page,owner),undefined,'ambiguous account control is not accepted');
    await context.close();
  }finally{await browser.close();}
});
