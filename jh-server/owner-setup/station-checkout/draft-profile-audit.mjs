// Developer-only offline audit, outside the receiver and the MCP surface.
// node station-checkout/draft-profile-audit.mjs --profiles station-web-worker/checkout-profiles.json --url '<exact product URL>'
// Exit 0 means only static compatibility. Exit 1 means blocked, 2 invalid CLI.
// Never start a browser, grant a binding, activate a profile or echo its contents.
import {basename,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadCheckoutProfiles,validateCheckoutProfile} from '../station-web-worker/checkout-browser.mjs';
import {checkoutCapabilitiesFromProfiles} from './capabilities.mjs';
import {allowedEntryUrl,normalizeCheckoutResult,validateSnapshotAction} from './contract.mjs';
import {checkoutDraftForUrl,nextCheckoutDraftAction} from './selection.mjs';

const report = reason => ({version:1,mode:'offline',status:reason?'blocked':'static_checks_passed',
  reason:reason??null,liveVerified:false,executionAuthorized:false});

// The receiver applies strict uniqueness to entryUrls, but permits more
// general startUrl profiles. Require even a startUrl and its next destination
// to have exactly one candidate page and one read-only document route here.
function documentPage(profile,raw) {
  if (allowedEntryUrl(raw)!==raw) return null;
  const url=new URL(raw), fields=Object.fromEntries(url.searchParams);
  if (url.searchParams.size!==Object.keys(fields).length) return null;
  const match = item => item.origin===url.origin && item.path===url.pathname &&
    Object.keys(fields).every(key=>Object.hasOwn(item.query,key)) &&
    Object.entries(item.query).every(([key,r])=>{
      if (!Object.hasOwn(fields,key)) return !r.required;
      const v=fields[key];
      return v.length<=(r.maxLength??500) && (r.literal==null || r.literal===v) &&
        (r.values==null || r.values.includes(v));
    });
  const pages=profile.pages.filter(match);
  const routes=profile.network.filter(r=>r.method==='GET' && r.resourceTypes.includes('document') && match(r));
  return pages.length===1 && routes.length===1 && routes[0].mode==='read' ? pages[0] : null;
}

const targetKey = t => JSON.stringify(t.selector ? ['selector',t.selector] : ['role',t.role,t.name]);
const unique = targets => new Set(targets.map(targetKey)).size===targets.length;
function reviewIssue(p,review) {
  const {merchant,purpose,amount,currency,selectedOptions}=review.summary;
  const final=review.finalControl;
  if (selectedOptions.length!==12 || !unique([merchant,purpose,amount,currency,...selectedOptions,final.target]))
    return 'review_targets_incomplete_or_repeated';
  if (p.pages.some(page=>page.controls.some(c=>targetKey(c.target)===targetKey(final.target))))
    return 'final_target_reused';
  // Conservatively reject shared write endpoints even if bodies differ.
  for (const id of final.requestRules) {
    const rule=p.network.find(r=>r.id===id);
    if (['GET','HEAD'].includes(rule.method) || p.network.some(r=>r.mode!=='final' &&
        r.origin===rule.origin && r.path===rule.path && r.method===rule.method)) return 'final_rule_not_isolated';
  }
  return null;
}

function planIssue(p,entry,draft,review) {
  if (!unique(entry.controls.map(c=>c.target))) return 'duplicate_control_target';
  // A static profile cannot prove a person's choice. Report the owner step
  // explicitly instead of silently predicting (or performing) either click.
  const declines=entry.controls.filter(c=>c.label==='신청 안 함');
  if (declines.length) {
    const pair=new Set(['#option-mx-careplus-no','#option-divide-payment-no']);
    if (draft.modelCode!=='SM-R640NZKAKOO' || declines.length!==2 ||
        !declines.every(c=>c.action==='click' && pair.delete(c.target.selector))) return 'optional_controls_unverified';
    return 'owner_option_choices_required';
  }
  // Exercise the unchanged runtime contract and planner with synthetic refs.
  // Allowed select values give only possible labels. Live option text, page
  // identity and all twelve review lines must still be verified on PC.
  const controls=[];
  for (const c of entry.controls) {
    const projected={ref:'r_'+String(controls.length+1).padStart(32,'0'),label:c.label,action:c.action};
    if (c.field) projected.field=c.field;
    if (c.action==='select') {
      if (!c.values?.length) return 'select_values_unverified';
      projected.options=c.values.map(value=>({value,label:value===draft.modelCode ?
        (c.label==='색상' ? draft.color : draft.product) : value}));
    }
    controls.push(projected);
  }
  const sessionId='00000000-0000-0000-0000-000000000001', actionId='00000000-0000-0000-0000-000000000002';
  const observed=normalizeCheckoutResult({sessionId,actionId,revision:1,merchantId:p.id,state:'ready',
    url:draft.url,title:'Offline compatibility probe',controls});
  if (!observed) return 'control_rejected_by_contract';
  const completed=[];
  for (let i=0;i<4;i++) {
    const choice=nextCheckoutDraftAction(draft,observed,completed);
    if (!choice) return 'order_review_step_missing_or_ambiguous';
    const {kind,...action}=choice;
    if (!validateSnapshotAction({kind:'checkout',operation:'action',sessionId,actionId,revision:1,...action},observed))
      return 'action_rejected_by_contract';
    if (kind!=='review') {completed.push(kind);continue;}
    const step=entry.controls[controls.findIndex(c=>c.ref===choice.ref)];
    // A click alone has no statically bound destination in this protocol.
    if (step.action!=='navigate') return 'order_review_destination_unproven';
    const destination=documentPage(p,step.destination);
    if (destination===review) return null;
    if (destination?.phase!=='authentication') return 'order_review_route_unverified';
    // A POST rule elsewhere in the catalog is not evidence that the observed
    // login landing can submit it. Every authentication POST must originate on
    // an explicitly reviewed authentication-page origin; one must be on this
    // exact login page's origin. Never infer or follow a return redirect here.
    const authOrigins=new Set(p.pages.filter(page=>page.phase==='authentication').map(page=>page.origin));
    const authPosts=p.network.filter(r=>r.mode==='authentication' && r.method==='POST' &&
      r.resourceTypes.includes('document'));
    if(!authPosts.length || !authPosts.some(r=>r.origin===destination.origin))
      return 'authentication_route_missing';
    if(authPosts.some(r=>!authOrigins.has(r.origin)))return 'authentication_origin_unreviewed';
    if(authPosts.some(r=>p.network.some(other=>other!==r && other.origin===r.origin &&
        other.path===r.path && other.method===r.method && other.mode!=='authentication')))
      return 'authentication_endpoint_conflict';
    // An authentication redirect cannot be proved offline. Require at least
    // one unambiguous, readable fixed review page before live verification.
    if (documentPage(p,review.origin+review.path)!==review) return 'return_review_route_unverified';
    return null;
  }
  return 'order_review_step_missing_or_ambiguous';
}

export function auditDraftProfiles(raw,url) {
  try {
    const draft=checkoutDraftForUrl(url);
    if (!draft) return report('unsupported_exact_selection');
    if (!Array.isArray(raw) || raw.length>50) return report('invalid_catalog');
    const profiles=raw.map(validateCheckoutProfile);
    if (profiles.some(p=>!p) || !checkoutCapabilitiesFromProfiles(profiles)) return report('invalid_catalog');
    const p=profiles.find(p=>p.id===draft.merchantId);
    if (!p) return report('merchant_profile_missing');
    if (![p.startUrl,...(p.entryUrls??[])].includes(url)) return report('exact_entry_missing');
    const entry=documentPage(p,url);
    if (entry?.phase!=='prepare') return report('entry_not_unique_readonly_prepare');
    const reviews=p.pages.filter(page=>page.phase==='review');
    if (reviews.length!==1) return report('review_page_missing_or_ambiguous');
    return report(reviewIssue(p,reviews[0]) || planIssue(p,entry,draft,reviews[0]));
  } catch {return report('invalid_catalog');}
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  let result;
  if (args.length!==4 || args[0]!=='--profiles' || args[2]!=='--url' ||
      basename(args[1])!=='checkout-profiles.json' || /^[\\/]{2}/u.test(args[1]) || !args[3]) {
    result=report('invalid_arguments');
  } else {
    try {result=auditDraftProfiles(loadCheckoutProfiles(resolve(args[1])),args[3]);}
    catch {result=report('catalog_unreadable_or_invalid');}
  }
  process.stdout.write(JSON.stringify(result)+'\n');
  process.exitCode=result.reason==='invalid_arguments' ? 2 : result.reason ? 1 : 0;
}
