import { isDeepStrictEqual } from 'node:util';
import { evaluate, reconcile } from './policy.mjs';

export const BUNDLE_SCHEMA = 'splitledger.evidence-bundle.v1';

// A bundle is a portable simulation record, not an authenticated or on-chain proof.
// Recompute with the current supported policy rather than trusting any imported result.
export function verifyBundle(bundle) {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)
      || bundle.schema !== BUNDLE_SCHEMA || !bundle.preview
      || !Object.hasOwn(bundle, 'reconciliation')
      || Object.keys(bundle).length !== 3) {
    throw new Error('Invalid or unsupported evidence bundle.');
  }
  const expectedPreview = evaluate(bundle.preview.intent);
  if (!isDeepStrictEqual(bundle.preview, expectedPreview)) {
    return { status: 'inconsistent', stage: 'policy_preview', mode: 'simulation', chainVerified: false };
  }
  if (bundle.reconciliation !== null) {
    if (!bundle.reconciliation || typeof bundle.reconciliation !== 'object') {
      throw new Error('Invalid reconciliation record.');
    }
    const expectedReport = reconcile(expectedPreview.intent, bundle.reconciliation.observed);
    if (!isDeepStrictEqual(bundle.reconciliation, expectedReport)) {
      return { status: 'inconsistent', stage: 'reconciliation', mode: 'simulation', chainVerified: false };
    }
  }
  return {
    status: 'consistent', mode: 'simulation', chainVerified: false,
    scope: bundle.reconciliation === null ? 'preview_only' : 'preview_and_reconciliation',
    policyDecision: expectedPreview.decision,
    reconciliationDecision: bundle.reconciliation?.decision ?? null,
    evidenceDigest: bundle.reconciliation?.evidenceDigest ?? expectedPreview.evidenceDigest
  };
}
