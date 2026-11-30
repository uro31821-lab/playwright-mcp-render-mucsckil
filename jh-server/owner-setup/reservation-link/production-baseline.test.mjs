import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {durableNativeJobPolicy} from '../deployment/durable-native-job-policy.mjs';

// Production commit bea723f includes the signed right-pane route added by de7223a.
test('the four Durable sources match the deployed production blobs',()=>{
  const files={
    'durable-live-release.mjs':'7eb67cd9d682a23561f08e3444548f98afebbb38',
    'durable-payment-clean-restart-patch.mjs':'c3475cf4eef55628d5e9a862853e0cc886086a4b',
    'jh155-all-modules-patch.mjs':'87e425597f8caaca255e903d32bfde754432127b',
    'jh155-split-integration-patch.mjs':'2940a936cb699155cd293cbe86bdd59b7a4327d0'
  };
  for(const [name,expected] of Object.entries(files)){
    const bytes=readFileSync(new URL('../deployment/'+name,import.meta.url));
    const sha=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
    assert.equal(sha,expected,name);
  }
});

test('production rejects every action in the original split-read denial matrix',()=>{
  const types={
    split_screen_session_save_analysis:'DURABLE_EXACT_SPLIT_LIFECYCLE_SCOPE_REQUIRED',
    split_screen_session_input_preflight:'DURABLE_OPERATION_NOT_SUPPORTED',
    split_screen_session_followup:'DURABLE_OPERATION_NOT_SUPPORTED',
    split_screen_session_finish:'DURABLE_EXACT_SPLIT_LIFECYCLE_SCOPE_REQUIRED',
    split_screen_session_cancel:'DURABLE_OPERATION_NOT_SUPPORTED'
  };
  for(const [type,expected] of Object.entries(types)){
    for(const effect of ['READ_ONLY','REVERSIBLE_WRITE','MUTATION']){
      const job={type,mcpToolName:'life_android_execute_computer_action',secureRequestedEffect:effect,
        status:'queued',secureSessionId:'synthetic-active-session',targetDeviceId:'synthetic-device'};
      const result=durableNativeJobPolicy(job,{contextId:'ssc_'+'b'.repeat(32),action:'CLICK',command:'눌러줘'});
      assert.equal(result.kind,'DENY',type+' '+effect);
      assert.equal(result.code,expected,type+' '+effect);
    }
  }
});
