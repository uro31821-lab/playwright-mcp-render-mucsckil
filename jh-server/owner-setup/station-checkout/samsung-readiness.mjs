// Read-only Samsung selected-item readiness. This module is NOT a merchant
// profile and cannot grant navigation, input, checkout, authentication or payment.
export const SAMSUNG_BUDS4_PRO_BLACK = Object.freeze({
  merchantId: 'samsung-kr', product: '갤럭시 버즈4 프로', modelCode: 'SM-R640NZKAKOO',
  color: '블랙', quantity: 1,
  productUrl: 'https://www.samsung.com/sec/buds/galaxy-buds4/buy/?modelCode=SM-R640NZKAKOO',
  accountLandingUrl: 'https://www.samsung.com/sec/loginOrderNonMember/'
});
const own = (v,k) => Object.hasOwn(v,k);
function observation(v,url,model=null) {
  return v && Object.getPrototypeOf(v)===Object.prototype &&
    Object.keys(v).every(k=>['url','state','modelCode'].includes(k)) &&
    v.url===url && v.state==='public_page_read' &&
    (model===null ? !own(v,'modelCode') : v.modelCode===model);
}
// Deliberately never report live verification or execution authority from a
// caller-supplied observation or a claimed profile configuration status.
export function samsungCheckoutReadiness(raw={}) {
  const v = raw && Object.getPrototypeOf(raw)===Object.prototype ? raw : {};
  const item = SAMSUNG_BUDS4_PRO_BLACK;
  const exactItem=v.productUrl===item.productUrl;
  const productRead=exactItem&&observation(v.productObservation,item.productUrl,item.modelCode);
  const landingRead=observation(v.accountObservation,item.accountLandingUrl);
  const p=v.profileStatus;
  const profile=['not_configured','unavailable','needs_review','configured'].includes(p)
    ? (p==='configured'?'configured_unverified':p) : 'unavailable';
  return {
    version:1,mode:'read_only_development',product:item.product+' '+item.color+' '+item.quantity+'개',
    productModel:item.modelCode,
    productEntry:productRead?'public_page_confirmed':
      exactItem&&v.productObservation?.state==='policy_blocked'?'policy_blocked':'unverified',
    accountLanding:landingRead?'public_landing_confirmed_not_authenticated':'unverified',
    authenticationReturn:'unverified',orderReview:'unverified',
    shippingAndDiscount:'unverified',finalPayment:'owner_only_not_tested',
    merchantProfile:profile,checkoutCanStart:false,checkoutSubmissionAllowed:false,
    paymentSubmissionAllowed:false,liveVerified:false,
    blockers:['merchant_profile_review_required','login_return_unverified',
      'order_review_route_unverified','delivery_and_discount_unverified','payment_owner_only']
  };
}
