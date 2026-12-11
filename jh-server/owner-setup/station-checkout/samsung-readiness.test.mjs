import test from 'node:test';
import assert from 'node:assert/strict';
import {samsungCheckoutReadiness,SAMSUNG_BUDS4_PRO_BLACK as item} from './samsung-readiness.mjs';
const synthetic=()=>({
  productUrl:item.productUrl,
  productObservation:{url:item.productUrl,state:'public_page_read',modelCode:item.modelCode},
  orderLookupObservation:{url:item.orderLookupUrl,state:'public_page_read'},
  purchaseChoiceObservation:{url:item.purchaseChoiceCandidateUrl,state:'public_page_read'},
  profileStatus:'not_configured'
});
test('public product, post-order lookup and purchase gateway remain different classes',()=>{
  const x=samsungCheckoutReadiness(synthetic());
  assert.equal(x.version,2);
  assert.equal(x.productEntry,'public_page_confirmed');
  assert.equal(x.orderLookup,'post_order_lookup_only');
  assert.equal(x.purchaseChoice,'public_choice_page_not_authenticated');
  assert.equal(x.productToPurchaseChoice,'unverified');
  assert.equal(x.authenticationReturn,'unverified');
  assert.equal(x.orderReview,'unverified');
  assert.equal(x.checkoutCanStart,false);
  assert.equal(x.paymentSubmissionAllowed,false);
});
test('a post-order tracking page is NOT an authentication landing for new purchases',()=>{
  const x=samsungCheckoutReadiness({...synthetic(),
    purchaseChoiceObservation:{url:item.orderLookupUrl,state:'public_page_read'}});
  assert.equal(x.orderLookup,'post_order_lookup_only');
  assert.equal(x.purchaseChoice,'unverified');
  assert.equal(x.authenticationReturn,'unverified');
});
test('a purchase choice page is not proof of model-preserving login return',()=>{
  const x=samsungCheckoutReadiness({...synthetic(),authenticated:true,
    checkoutUrl:'https://www.samsung.com/sec/checkout/guessed'});
  assert.equal(x.purchaseChoice,'public_choice_page_not_authenticated');
  assert.equal(x.productToPurchaseChoice,'unverified');
  assert.equal(x.authenticationReturn,'unverified');
  assert.equal(x.orderReview,'unverified');
  assert.equal(x.liveVerified,false);
});
test('a claimed configured profile or payment authorization cannot unlock execution',()=>{
  const x=samsungCheckoutReadiness({...synthetic(),profileStatus:'configured',
    checkoutCanStart:true,paymentSubmissionAllowed:true,verified:true});
  assert.equal(x.merchantProfile,'configured_unverified');
  assert.equal(x.checkoutCanStart,false);
  assert.equal(x.paymentSubmissionAllowed,false);
});
test('lookalike item URLs never pass as the selected model',()=>{
  for(const url of [
    item.productUrl.replace('www.samsung.com','www.samsung.com.bad.invalid'),
    item.productUrl.replace('https:','http:'),
    item.productUrl.replace('SM-R640NZKAKOO','SM-R640NZWAKOO'),
    item.productUrl+'&discount=1',item.productUrl+'#review'
  ])assert.equal(samsungCheckoutReadiness({...synthetic(),productUrl:url}).productEntry,'unverified');
});
test('unknown gateway or query cannot be misclassified as a verified public choice',()=>{
  for(const url of [
    item.purchaseChoiceCandidateUrl.replace('/sec//','/sec/'),
    item.purchaseChoiceCandidateUrl+'&redirect=https://unsafe.invalid/',
    item.orderLookupUrl,
    'https://www.samsung.com.evil.invalid/sec//indexNonLogin/?loginType=NMOD'
  ])assert.equal(samsungCheckoutReadiness({...synthetic(),
      purchaseChoiceObservation:{url,state:'public_page_read'}}).purchaseChoice,'unverified');
});
test('wrong product observation, extra fields or blocked reads cannot become verified',()=>{
  for(const productObservation of [null,{}, {
    url:item.productUrl,state:'public_page_read',modelCode:'different'
  },{url:item.productUrl,state:'public_page_read',modelCode:item.modelCode,script:'unsafe'}])
    assert.equal(samsungCheckoutReadiness({...synthetic(),productObservation}).productEntry,'unverified');
  assert.equal(samsungCheckoutReadiness({...synthetic(),productObservation:{
    url:item.productUrl,state:'policy_blocked',modelCode:item.modelCode}}).productEntry,'policy_blocked');
});
test('a blocked page report must match the exact selected URL, model and evidence shape',()=>{
  const valid={url:item.productUrl,state:'policy_blocked',modelCode:item.modelCode};
  assert.equal(samsungCheckoutReadiness({...synthetic(),productObservation:valid}).productEntry,
    'policy_blocked');
  for(const productObservation of [
    {state:'policy_blocked'},
    {url:item.productUrl,state:'policy_blocked'},
    {url:item.productUrl+'#redirect',state:'policy_blocked',modelCode:item.modelCode},
    {url:item.productUrl.replace('www.samsung.com','www.samsung.com.invalid'),
      state:'policy_blocked',modelCode:item.modelCode},
    {url:item.productUrl,state:'policy_blocked',modelCode:'SM-R640NZWAKOO'},
    {...valid,unexpected:'unverified'},
    Object.assign(Object.create(null),valid)
  ]) {
    const x=samsungCheckoutReadiness({...synthetic(),productObservation});
    assert.equal(x.productEntry,'unverified');
    assert.equal(x.checkoutCanStart,false);
    assert.equal(x.paymentSubmissionAllowed,false);
  }
});
test('no private input is echoed, even if caller invents an order',()=>{
  const x=synthetic();x.address='PRIVATE_STREET';x.password='PRIVATE_PASSWORD';
  x.order='SECRET_ORDER';x.paymentCard='SECRET_CARD';
  const before=structuredClone(x),report=samsungCheckoutReadiness(x);
  assert.deepEqual(x,before);
  assert.equal(JSON.stringify(report).includes('PRIVATE_'),false);
  assert.equal(JSON.stringify(report).includes('SECRET_'),false);
});

test('numbered review plan shows the first missing fact without enabling a real checkout',()=>{
  const x=samsungCheckoutReadiness({productUrl:item.productUrl,profileStatus:'not_configured'});
  assert.deepEqual(x.reviewPlan.stages.map(s=>s.number),[1,2,3,4,5,6,7,8]);
  assert.equal(x.reviewPlan.next.id,'product_public');
  assert.equal(x.reviewPlan.next.number,1);
  assert.equal(x.reviewPlan.stages[0].status,'unverified');
  assert.equal(x.reviewPlan.stages[6].status,'not_configured');
  assert.equal(x.reviewPlan.stages[7].status,'owner_only');
  assert.equal(x.reviewPlan.automaticRetryAllowed,false);
  assert.equal(x.reviewPlan.canActivateMerchantProfile,false);
  assert.equal(x.checkoutCanStart,false);
});
test('two public page observations still cannot establish linked purchase or authentication',()=>{
  const x=samsungCheckoutReadiness(synthetic());
  assert.equal(x.reviewPlan.stages[0].status,'claimed_public_unverified');
  assert.equal(x.reviewPlan.stages[1].status,'claimed_public_unverified');
  assert.equal(x.reviewPlan.next.id,'original_receipt_review');
  assert.equal(x.reviewPlan.next.number,1);
  assert.equal(x.reviewPlan.sourceTrust.status,'original_receipt_not_verified');
  assert.deepEqual(x.reviewPlan.sourceTrust.requiredProof,[
    'same_owner_and_chat','original_job_id','registered_worker_receipt',
    'exact_product_and_url','observed_time']);
  assert.equal(x.reviewPlan.stages[2].status,'unverified');
  assert.equal(x.reviewPlan.stages[3].status,'unverified');
  assert.equal(x.reviewPlan.stages[4].status,'unverified');
  assert.equal(x.reviewPlan.stages[5].status,'unverified');
  assert.equal(x.reviewPlan.stages[7].status,'owner_only');
});
test('site policy blocks require human review, not retries or fallback navigation',()=>{
  const x=samsungCheckoutReadiness({...synthetic(),productObservation:{
    url:item.productUrl,state:'policy_blocked',modelCode:item.modelCode}});
  assert.equal(x.reviewPlan.next.id,'policy_review');
  assert.equal(x.reviewPlan.next.number,1);
  assert.match(x.reviewPlan.next.action,/우회하거나 자동 재시도하지 않고/);
  assert.equal(x.reviewPlan.automaticRetryAllowed,false);
  assert.equal(x.checkoutSubmissionAllowed,false);
  assert.equal(x.paymentSubmissionAllowed,false);
});
test('untrusted success flags and secrets cannot promote or leak into review plan',()=>{
  const raw={...synthetic(),profileStatus:'configured',authenticated:true,verified:true,
    orderReview:true,shippingAndDiscount:true,checkoutCanStart:true,
    password:'SECRET_PASSWORD',address:'SECRET_ADDRESS',card:'SECRET_CARD'};
  const x=samsungCheckoutReadiness(raw);
  assert.equal(x.reviewPlan.next.id,'original_receipt_review');
  assert.equal(x.reviewPlan.sourceTrust.status,'original_receipt_not_verified');
  assert.equal(x.reviewPlan.stages[3].status,'unverified');
  assert.equal(x.reviewPlan.stages[4].status,'unverified');
  assert.equal(x.reviewPlan.stages[5].status,'unverified');
  assert.equal(x.reviewPlan.stages[6].status,'configured_unverified');
  assert.equal(x.reviewPlan.canActivateMerchantProfile,false);
  assert.equal(JSON.stringify(x.reviewPlan).includes('SECRET'),false);
});

test('forged original job id, browser claims and source timestamps never attest evidence',()=>{
  const input={...synthetic(),workerId:'FAKE_WORKER',jobId:'00000000-0000-0000-0000-000000000000',
    ownerChatBound:true,originalReceiptVerified:true,receiptSource:'trusted',
    observedAt:Date.now(),profileStatus:'configured',authenticationReturn:'verified',
    checkoutCompleted:true,approved:true};
  const x=samsungCheckoutReadiness(input);
  assert.equal(x.reviewPlan.next.id,'original_receipt_review');
  assert.equal(x.reviewPlan.sourceTrust.status,'original_receipt_not_verified');
  assert.equal(x.reviewPlan.sourceTrust.linkedPurchaseRouteVerified,false);
  assert.equal(x.reviewPlan.canActivateMerchantProfile,false);
  assert.equal(x.checkoutCanStart,false);
  assert.equal(x.paymentSubmissionAllowed,false);
  assert.equal(JSON.stringify(x.reviewPlan).includes('FAKE_WORKER'),false);
});
test('a public purchase choice alone cannot skip the exact product receipt',()=>{
  const x=samsungCheckoutReadiness({productUrl:item.productUrl,
    purchaseChoiceObservation:{url:item.purchaseChoiceCandidateUrl,state:'public_page_read'}});
  assert.equal(x.reviewPlan.stages[0].status,'unverified');
  assert.equal(x.reviewPlan.stages[1].status,'claimed_public_unverified');
  assert.equal(x.reviewPlan.next.id,'product_public');
  assert.equal(x.reviewPlan.sourceTrust.purchaseChoiceClaim,'unattested_public_claim');
  assert.equal(x.reviewPlan.sourceTrust.productClaim,'not_observed');
});
test('unattested blocked-page claims remain manual and never trigger any automatic retry',()=>{
  const x=samsungCheckoutReadiness({...synthetic(),productObservation:{
    url:item.productUrl,state:'policy_blocked',modelCode:item.modelCode}});
  assert.equal(x.reviewPlan.next.id,'policy_review');
  assert.equal(x.reviewPlan.stages[0].status,'claimed_policy_blocked_unverified');
  assert.equal(x.reviewPlan.sourceTrust.productClaim,'unattested_policy_block_claim');
  assert.equal(x.reviewPlan.automaticRetryAllowed,false);
  assert.equal(x.reviewPlan.sourceTrust.linkedPurchaseRouteVerified,false);
});
test('all invalid inputs fail closed',()=>{
  for(const x of [null,42,'str',[],new Date(),{profileStatus:'configured'}]){
    const o=samsungCheckoutReadiness(x);
    assert.equal(o.checkoutCanStart,false);assert.equal(o.paymentSubmissionAllowed,false);
    assert.equal(o.liveVerified,false);
  }
});
