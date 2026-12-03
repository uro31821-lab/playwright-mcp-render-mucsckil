import {createMediaMcpHandler} from './media-mcp.mjs';
import {assertConfig} from '../deployment/owner-config.mjs';
import {createStationOwnerConsent, parseConnectedApp} from '../gemini-media/station-owner-consent.mjs';
import {createStationReadonlyHandler} from './handler.mjs';

// Called once from the owner host after its storage and account checks.
export function installStationStatusHost(config, clock, mediaService) {
  assertConfig(config);
  // The generated owner entry validates these flags before starting the host.
  // This route uses only the settings and never opens a job or budget database.
  const analysis = process.env.JH_GEMINI_ANALYSIS_ENABLED === '1';
  const generation = process.env.JH_GEMINI_GENERATION_ENABLED === '1';
  const readStatus = () => ({ok: true, features: {analysis: {enabled: analysis}, generation: {enabled: generation}},
    hardBillingCapGuaranteed: false});
  const {serverOrigin, googleWebClientId, ownerSubject} = config;
  const rawApp = process.env.JH_STATION_GOOGLE_CONNECTED_APP_JSON;
  const connectedApp = parseConnectedApp(rawApp, googleWebClientId, process.env.JH_STATION_GEMINI_CLIENT_SECRET);
  if (rawApp && !connectedApp) process.emitWarning('Private Gemini station connection configuration is invalid and was disabled.');
  const configForGate = {serverOrigin, googleWebClientId, ownerSubject, connectedApp, clock};
  const ownerGate = createStationOwnerConsent(configForGate);
  const status = createStationReadonlyHandler({origin: serverOrigin, ownerGate, readStatus, connectedApp, clock,
    googleDomainProofJson: process.env.JH_GOOGLE_CONNECTED_APPS_VERIFICATION_JSON});
  if (!connectedApp?.secretDigest || !mediaService) return status;
  const media = createStationReadonlyHandler({origin: serverOrigin, connectedApp, readStatus, clock, mediaHandler: createMediaMcpHandler(mediaService),
    ownerGate: createStationOwnerConsent({...configForGate, media: true})});
  const handle = async (req, res) => await media(req, res) || status(req, res);
  handle.close = () => { media.close(); status.close(); };
  return handle;
}
