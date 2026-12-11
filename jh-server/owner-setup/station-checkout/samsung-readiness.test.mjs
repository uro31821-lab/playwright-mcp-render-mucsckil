import test from 'node:test';
import assert from 'node:assert/strict';
import {samsungCheckoutReadiness,SAMSUNG_BUDS4_PRO_BLACK as item} from './samsung-readiness.mjs';
const synthetic=()=>({
  productUrl:item.productUrl,
  productObservation:{url:item.productUrl,state:'public_page_read',modelCode:item.modelCode},
  accountObservation:{url:item.accountLandingUrl,state:'public_page_read'},
  profileStatus:'not_configured'
});
test('two public URLs do not authorize checkout or establish authenticated return',()=>{
  const x=samsungCheckoutReadiness(synthetic());
  assert.equal(x.productEntry,'public_page_confirmed');
  assert.equal(x.accountLanding,'public_landing_confirmed_not_authenticated');
  assert.equal(x.authenticationReturn,'unverified');
  assert.equal(x.orderReview,'unverified');
  assert.equal(x.checkoutCanStart,false);
  assert.equal(x.paymentSubmissionAllowed,false);
});
test('a caller claiming configured profile remains unverified',()=>{
  const x=samsungCheckoutReadiness({...synthetic(),profileStatus:'configured',authSuccess:true});
  assert.equal(x.merchantProfile,'configured_unverified');
  assert.equal(x.liveVerified,false);
  assert.equal(x.checkoutCanStart,false);
});
test('a changed host, SKU, query or fragment never matches the selected item',()=>{
  const bad=[
    item.productUrl.replace('www.samsung.com','www.samsung.com.evil.invalid'),
    item.productUrl.replace('https:','http:'),
    item.productUrl.replace('SM-R640NZKAKOO','SM-R640NZWAKOO'),
    item.productUrl+'&discount=1',item.productUrl+'#login'
  ];
  for (const url of bad) assert.equal(samsungCheckoutReadiness({...synthetic(),productUrl:url}).productEntry,'unverified');
});
test('a wrong observation cannot be promoted by product URL alone',()=>{
  for (const productObservation of [null,{},{
    url:item.productUrl,state:'public_page_read',modelCode:'wrong'
  },{url:item.productUrl,state:'public_page_read',modelCode:item.modelCode,script:'evil'}])
    assert.equal(samsungCheckoutReadiness({...synthetic(),productObservation}).productEntry,'unverified');
});
test('blocked public page is not reported as confirmed',()=>{
  const x=samsungCheckoutReadiness({...synthetic(),productObservation:{
    url:item.productUrl,state:'policy_blocked',modelCode:item.modelCode}});
  assert.equal(x.productEntry,'policy_blocked');assert.equal(x.liveVerified,false);
});
test('do not echo private input or arbitrary URLs',()=>{
  const x=synthetic();x.address='PRIVATE_STREET';x.password='PRIVATE_PASSWORD';x.checkoutUrl='https://evil.invalid/';
  const before=structuredClone(x),report=samsungCheckoutReadiness(x);
  assert.deepEqual(x,before);
  assert.equal(JSON.stringify(report).includes('PRIVATE_'),false);
  assert.equal(JSON.stringify(report).includes('evil.invalid'),false);
});
test('untrusted input shapes always fail closed',()=>{
  for (const input of [null,42,'str',[],new Date(),{profileStatus:'configured'}]) {
    const x=samsungCheckoutReadiness(input);
    assert.equal(x.checkoutCanStart,false);assert.equal(x.paymentSubmissionAllowed,false);
  }
});
