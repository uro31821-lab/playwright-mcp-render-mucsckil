import {assertConfig} from '../deployment/owner-config.mjs';
import {createStationOwnerConsent} from '../gemini-media/station-owner-consent.mjs';
import {createStationReadonlyHandler} from './handler.mjs';

// Called once from the owner host after its storage and account checks.
export function installStationStatusHost(config, clock) {
  assertConfig(config);
  // The generated owner entry validates these flags before starting the host.
  // This route uses only the settings and never opens a job or budget database.
  const analysis = process.env.JH_GEMINI_ANALYSIS_ENABLED === '1';
  const generation = process.env.JH_GEMINI_GENERATION_ENABLED === '1';
  const readStatus = () => ({ok: true, features: {analysis: {enabled: analysis}, generation: {enabled: generation}},
    hardBillingCapGuaranteed: false});
  const {serverOrigin, googleWebClientId, ownerSubject} = config;
  const ownerGate = createStationOwnerConsent({serverOrigin, googleWebClientId, ownerSubject, clock});
  return createStationReadonlyHandler({origin: serverOrigin, ownerGate, readStatus, clock});
}
