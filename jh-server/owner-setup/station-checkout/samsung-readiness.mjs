// Public-page classification only. This is NOT a reviewed checkout profile.
// Neither an order-history lookup nor a purchase sign-in choice is proof of an
// authenticated session, item-preserving return, reviewed total or payment.
export const SAMSUNG_BUDS4_PRO_BLACK = Object.freeze({
  merchantId:'samsung-kr', product:'갤럭시 버즈4 프로', modelCode:'SM-R640NZKAKOO',
  color:'블랙', quantity:1,
  productUrl:'https://www.samsung.com/sec/buds/galaxy-buds4/buy/?modelCode=SM-R640NZKAKOO',
  orderLookupUrl:'https://www.samsung.com/sec/loginOrderNonMember/',
  // Observed as a public *choice page*, not as a reviewed authentication
  // callback or proof this model reaches that page during a live order.
  purchaseChoiceCandidateUrl:'https://www.samsung.com/sec//indexNonLogin/?loginType=NMOD'
});
const own=(v,k)=>Object.hasOwn(v,k);
function observation(v,url,model=null,state='public_page_read') {
  return v && Object.getPrototypeOf(v)===Object.prototype &&
    Object.keys(v).every(k=>['url','state','modelCode'].includes(k)) &&
    v.url===url && v.state===state &&
    (model===null?!own(v,'modelCode'):v.modelCode===model);
}

// The review plan is evidence inventory, NOT a site automation recipe. Public
// page observations never establish a product-preserving transition, user
// authentication, an order review or permission to purchase.
function evidenceReviewPlan(readiness) {
  const stages = [
    {number:1,id:'product_public',label:'정확한 모델 상품 공개 화면',
      status:readiness.productEntry==='public_page_confirmed'?'public_only':readiness.productEntry},
    {number:2,id:'purchase_choice_public',label:'구매 방식 선택 공개 화면',
      status:readiness.purchaseChoice==='public_choice_page_not_authenticated'?'public_only':'unverified'},
    {number:3,id:'product_to_choice',label:'상품에서 구매 방식 선택으로 이어지는 실제 경로',
      status:'unverified'},
    {number:4,id:'authentication_return',label:'로그인 후 동일 상품·수량으로 복귀',
      status:'unverified'},
    {number:5,id:'order_review',label:'주문서의 모델·수량·선택 항목 검토',
      status:'unverified'},
    {number:6,id:'shipping_discount',label:'제주 배송 가능·추가배송비·할인·최종 합계',
      status:'unverified'},
    {number:7,id:'merchant_profile',label:'사이트별 실행 규칙의 독립 검토',
      status:readiness.merchantProfile},
    {number:8,id:'final_payment',label:'최종 결제 버튼',
      status:'owner_only'}
  ];
  let next=stages[0];
  if(readiness.productEntry==='policy_blocked') {
    next={number:1,id:'policy_review',label:'사이트 정책 차단 검토',
      status:'manual_review_required'};
  } else if(stages[0].status==='public_only') {
    next=stages[1].status==='public_only'?stages[2]:stages[1];
  }
  const instructions={
    policy_review:'접근 차단을 우회하거나 자동 재시도하지 않고 사이트의 허용 정책을 확인합니다.',
    product_public:'실제 사이트의 정확한 모델 공개 화면을 확인한 독립적인 근거가 필요합니다.',
    purchase_choice_public:'구매 방식 선택의 공식 공개 화면을 확인한 근거가 필요합니다.',
    product_to_choice:'공개 화면 두 개만으로 연결된 구매 동선을 가정하지 않고 실제 이동 근거를 검토합니다.'
  };
  return {
    version:1,mode:'read_only_no_execution',stages,
    next:{number:next.number,id:next.id,action:instructions[next.id]},
    automaticRetryAllowed:false,
    canActivateMerchantProfile:false
  };
}

// Read-only diagnostics: ignore claimant-supplied "configured"/success flags.
// No order, authentication, payment or merchant access can be granted here.
export function samsungCheckoutReadiness(raw={}) {
  const v=raw && Object.getPrototypeOf(raw)===Object.prototype?raw:{};
  const item=SAMSUNG_BUDS4_PRO_BLACK;
  const exactItem=v.productUrl===item.productUrl;
  const productRead=exactItem&&observation(v.productObservation,item.productUrl,item.modelCode);
  const orderLookupRead=observation(v.orderLookupObservation,item.orderLookupUrl);
  const choicePageRead=observation(v.purchaseChoiceObservation,item.purchaseChoiceCandidateUrl);
  const p=v.profileStatus;
  const profile=['not_configured','unavailable','needs_review','configured'].includes(p)
    ?(p==='configured'?'configured_unverified':p):'unavailable';
  const result = {
    version:2,mode:'read_only_development',product:item.product+' '+item.color+' '+item.quantity+'개',
    productModel:item.modelCode,
    productEntry:productRead?'public_page_confirmed':
      exactItem&&observation(v.productObservation,item.productUrl,item.modelCode,'policy_blocked')?
        'policy_blocked':'unverified',
    orderLookup:orderLookupRead?'post_order_lookup_only':'unverified',
    purchaseChoice:choicePageRead?'public_choice_page_not_authenticated':'unverified',
    productToPurchaseChoice:'unverified',
    authenticationReturn:'unverified',orderReview:'unverified',
    shippingAndDiscount:'unverified',finalPayment:'owner_only_not_tested',
    merchantProfile:profile,checkoutCanStart:false,checkoutSubmissionAllowed:false,
    paymentSubmissionAllowed:false,liveVerified:false,
    blockers:['merchant_profile_review_required','purchase_gateway_route_unverified',
      'login_return_unverified','order_review_route_unverified',
      'delivery_and_discount_unverified','payment_owner_only']
  };
  return {...result,reviewPlan:evidenceReviewPlan(result)};
}
