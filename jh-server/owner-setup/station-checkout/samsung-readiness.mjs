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
  return {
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
}
